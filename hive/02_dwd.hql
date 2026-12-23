-- DWD：类型转换、字段标准化、业务有效性检查、按订单去重，形成可信明细。
USE sales_dw;
SET hive.execution.engine=mr;
SET hive.exec.mode.local.auto=false;
SET hive.exec.dynamic.partition=true;
SET hive.exec.dynamic.partition.mode=nonstrict;
SET hive.exec.max.dynamic.partitions=1000;
SET hive.exec.max.dynamic.partitions.pernode=500;

DROP TABLE IF EXISTS dwd_sales_detail;
CREATE TABLE dwd_sales_detail (
    order_id        BIGINT COMMENT '订单号',
    order_time      STRING COMMENT '标准化下单时间 HH:mm:ss',
    category        STRING COMMENT '标准商品类别',
    product_id      STRING COMMENT '标准化商品编码',
    region          STRING COMMENT '收货大区',
    channel         STRING COMMENT '标准化销售渠道',
    payment_method  STRING COMMENT '标准化支付方式',
    quantity        INT COMMENT '购买数量',
    unit_price      DECIMAL(12,2) COMMENT '含税单价',
    discount_amount DECIMAL(14,2) COMMENT '优惠金额',
    gross_amount    DECIMAL(14,2) COMMENT '折前金额=quantity*unit_price',
    sales_amount    DECIMAL(14,2) COMMENT '实付金额=折前金额-优惠金额'
)
COMMENT 'DWD 清洗后销售订单明细'
PARTITIONED BY (dt STRING COMMENT '订单日期 yyyy-MM-dd')
STORED AS ORC
TBLPROPERTIES ('orc.compress'='SNAPPY');

WITH normalized AS (
    SELECT
        TRIM(order_id) AS order_id_raw,
        TRIM(order_date) AS order_date_raw,
        TRIM(order_time) AS order_time_raw,
        TRIM(category) AS category_raw,
        UPPER(TRIM(product_id)) AS product_id_norm,
        TRIM(region) AS region_raw,
        CASE UPPER(TRIM(channel))
            WHEN 'APP' THEN 'APP'
            WHEN 'MINIAPP' THEN '小程序'
            WHEN '小程序' THEN '小程序'
            WHEN 'PC' THEN 'PC商城'
            WHEN 'STORE' THEN '线下门店'
            ELSE NULL
        END AS channel_norm,
        CASE UPPER(TRIM(payment_method))
            WHEN '支付宝' THEN '支付宝'
            WHEN '微信支付' THEN '微信支付'
            WHEN '银行卡' THEN '银行卡'
            WHEN '云闪付' THEN '云闪付'
            WHEN '银联云闪付' THEN '云闪付'
            WHEN 'UNIONPAY' THEN '云闪付'
            ELSE NULL
        END AS payment_norm,
        CAST(TRIM(quantity) AS INT) AS quantity_num,
        CASE WHEN TRIM(quantity) RLIKE '^[0-9]+$'
             THEN CAST(TRIM(quantity) AS DECIMAL(12,2)) ELSE NULL END AS quantity_dec,
        CAST(TRIM(unit_price) AS DECIMAL(14,2)) AS unit_price_num,
        CAST(TRIM(discount_amount) AS DECIMAL(14,2)) AS discount_num,
        CAST(TRIM(sales_amount) AS DECIMAL(14,2)) AS sales_num,
        TRIM(pt_dt) AS dt_raw
    FROM ods_sales_raw
    WHERE pt_category IN ('数码家电','服饰鞋包','食品生鲜','家居日用','美妆个护','图书文娱','未知类别')
),
checked AS (
    SELECT
        CAST(order_id_raw AS BIGINT) AS order_id,
        order_time_raw AS order_time,
        category_raw AS category,
        product_id_norm AS product_id,
        region_raw AS region,
        channel_norm AS channel,
        payment_norm AS payment_method,
        quantity_num AS quantity,
        unit_price_num AS unit_price,
        discount_num AS discount_amount,
        CAST(quantity_dec * unit_price_num AS DECIMAL(14,2)) AS gross_amount,
        sales_num AS sales_amount,
        dt_raw AS dt
    FROM normalized
    WHERE order_id_raw RLIKE '^[0-9]+$'
      AND order_date_raw RLIKE '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND order_date_raw = dt_raw
      AND order_time_raw RLIKE '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$'
      AND category_raw IN ('数码家电','服饰鞋包','食品生鲜','家居日用','美妆个护','图书文娱')
      AND product_id_norm RLIKE '^P[A-Z]{2}[0-9]{3}$'
      AND region_raw IN ('华东','华南','华北','华中','西南','西北','东北')
      AND channel_norm IS NOT NULL
      AND payment_norm IS NOT NULL
      AND quantity_num IS NOT NULL AND quantity_num BETWEEN 1 AND 100
      AND quantity_dec IS NOT NULL
      AND unit_price_num IS NOT NULL AND unit_price_num > 0
      AND discount_num IS NOT NULL AND discount_num >= 0
      AND sales_num IS NOT NULL
      AND discount_num <= CAST(quantity_dec * unit_price_num AS DECIMAL(14,2))
      AND ABS(sales_num - (CAST(quantity_dec * unit_price_num AS DECIMAL(14,2)) - discount_num)) < 0.005
),
deduplicated AS (
    SELECT
        order_id, order_time, category, product_id, region, channel, payment_method,
        quantity, unit_price, discount_amount, gross_amount, sales_amount, dt,
        ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY order_time, product_id) AS rn
    FROM checked
)
INSERT OVERWRITE TABLE dwd_sales_detail PARTITION (dt)
SELECT
    order_id, order_time, category, product_id, region, channel, payment_method,
    quantity, unit_price, discount_amount, gross_amount, sales_amount, dt
FROM deduplicated
WHERE rn = 1;

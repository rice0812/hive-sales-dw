-- DWS：以“日期×类别×地区×渠道×支付方式”为公共汇总粒度，沉淀可复用的轻聚合指标。
USE sales_dw;
SET hive.execution.engine=mr;
SET hive.exec.mode.local.auto=false;
SET hive.exec.dynamic.partition=true;
SET hive.exec.dynamic.partition.mode=nonstrict;

DROP TABLE IF EXISTS dws_sales_daily;
CREATE TABLE dws_sales_daily (
    category        STRING COMMENT '商品类别',
    region          STRING COMMENT '收货大区',
    channel         STRING COMMENT '销售渠道',
    payment_method  STRING COMMENT '支付方式',
    order_count     BIGINT COMMENT '订单数',
    total_quantity  BIGINT COMMENT '销售件数',
    gross_amount    DECIMAL(18,2) COMMENT '折前销售金额',
    discount_amount DECIMAL(18,2) COMMENT '优惠总额',
    sales_amount    DECIMAL(18,2) COMMENT '实付销售总额',
    avg_order_value DECIMAL(18,2) COMMENT '客单价=实付金额/订单数'
)
COMMENT 'DWS 销售多维度日汇总'
PARTITIONED BY (dt STRING COMMENT '统计日期')
STORED AS ORC
TBLPROPERTIES ('orc.compress'='SNAPPY');

INSERT OVERWRITE TABLE dws_sales_daily PARTITION (dt)
SELECT
    category, region, channel, payment_method,
    COUNT(*) AS order_count,
    SUM(quantity) AS total_quantity,
    SUM(gross_amount) AS gross_amount,
    SUM(discount_amount) AS discount_amount,
    SUM(sales_amount) AS sales_amount,
    CAST(ROUND(SUM(sales_amount) / COUNT(*), 2) AS DECIMAL(18,2)) AS avg_order_value,
    dt
FROM dwd_sales_detail
GROUP BY category, region, channel, payment_method, dt;

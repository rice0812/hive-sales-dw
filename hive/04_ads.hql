-- ADS：面向应用主题，从 DWS 汇总总体、日趋势及类别/地区/渠道/支付/类别×地区指标。
USE sales_dw;
SET hive.execution.engine=mr;
SET hive.exec.mode.local.auto=false;
SET hive.map.aggr=true;

DROP TABLE IF EXISTS ads_sales_overview;
CREATE TABLE ads_sales_overview (
    total_order_count BIGINT COMMENT '总订单数',
    total_quantity    BIGINT COMMENT '总销售件数',
    gross_amount      DECIMAL(18,2) COMMENT '折前销售总额',
    discount_amount   DECIMAL(18,2) COMMENT '优惠总额',
    sales_amount      DECIMAL(18,2) COMMENT '实付销售总额',
    avg_order_value   DECIMAL(18,2) COMMENT '整体客单价',
    discount_rate_pct DECIMAL(8,2) COMMENT '优惠率(%)=优惠/折前金额'
) COMMENT 'ADS 全周期销售总览' STORED AS ORC;

INSERT OVERWRITE TABLE ads_sales_overview
SELECT
    SUM(order_count), SUM(total_quantity), SUM(gross_amount), SUM(discount_amount), SUM(sales_amount),
    CAST(ROUND(SUM(sales_amount) / SUM(order_count), 2) AS DECIMAL(18,2)),
    CAST(ROUND(SUM(discount_amount) * 100 / SUM(gross_amount), 2) AS DECIMAL(8,2))
FROM dws_sales_daily;

DROP TABLE IF EXISTS ads_daily_sales;
CREATE TABLE ads_daily_sales (
    dt              STRING COMMENT '日期',
    order_count     BIGINT COMMENT '订单数',
    total_quantity  BIGINT COMMENT '销售件数',
    gross_amount    DECIMAL(18,2) COMMENT '折前销售金额',
    discount_amount DECIMAL(18,2) COMMENT '优惠总额',
    sales_amount    DECIMAL(18,2) COMMENT '实付销售总额',
    avg_order_value DECIMAL(18,2) COMMENT '客单价'
) COMMENT 'ADS 日销售趋势' STORED AS ORC;

INSERT OVERWRITE TABLE ads_daily_sales
SELECT
    dt, SUM(order_count), SUM(total_quantity), SUM(gross_amount), SUM(discount_amount), SUM(sales_amount),
    CAST(ROUND(SUM(sales_amount) / SUM(order_count), 2) AS DECIMAL(18,2))
FROM dws_sales_daily
GROUP BY dt;

DROP TABLE IF EXISTS ads_category_sales;
CREATE TABLE ads_category_sales (
    category        STRING COMMENT '商品类别',
    order_count     BIGINT,
    total_quantity  BIGINT,
    gross_amount    DECIMAL(18,2),
    discount_amount DECIMAL(18,2),
    sales_amount    DECIMAL(18,2),
    avg_order_value DECIMAL(18,2),
    sales_share_pct DECIMAL(8,2) COMMENT '实付销售额占比(%)'
) COMMENT 'ADS 类别销售贡献' STORED AS ORC;

WITH agg AS (
    SELECT category, SUM(order_count) AS order_count, SUM(total_quantity) AS total_quantity,
           SUM(gross_amount) AS gross_amount, SUM(discount_amount) AS discount_amount,
           SUM(sales_amount) AS sales_amount
    FROM dws_sales_daily GROUP BY category
), total AS (SELECT SUM(sales_amount) AS total_sales FROM dws_sales_daily)
INSERT OVERWRITE TABLE ads_category_sales
SELECT a.category, a.order_count, a.total_quantity, a.gross_amount, a.discount_amount, a.sales_amount,
       CAST(ROUND(a.sales_amount / a.order_count, 2) AS DECIMAL(18,2)),
       CAST(ROUND(a.sales_amount * 100 / t.total_sales, 2) AS DECIMAL(8,2))
FROM agg a CROSS JOIN total t;

DROP TABLE IF EXISTS ads_region_sales;
CREATE TABLE ads_region_sales (
    region           STRING COMMENT '收货大区',
    order_count      BIGINT,
    total_quantity   BIGINT,
    gross_amount     DECIMAL(18,2),
    discount_amount  DECIMAL(18,2),
    sales_amount     DECIMAL(18,2),
    avg_order_value  DECIMAL(18,2),
    sales_share_pct  DECIMAL(8,2)
) COMMENT 'ADS 地区销售分布' STORED AS ORC;

WITH agg AS (
    SELECT region, SUM(order_count) AS order_count, SUM(total_quantity) AS total_quantity,
           SUM(gross_amount) AS gross_amount, SUM(discount_amount) AS discount_amount,
           SUM(sales_amount) AS sales_amount
    FROM dws_sales_daily GROUP BY region
), total AS (SELECT SUM(sales_amount) AS total_sales FROM dws_sales_daily)
INSERT OVERWRITE TABLE ads_region_sales
SELECT a.region, a.order_count, a.total_quantity, a.gross_amount, a.discount_amount, a.sales_amount,
       CAST(ROUND(a.sales_amount / a.order_count, 2) AS DECIMAL(18,2)),
       CAST(ROUND(a.sales_amount * 100 / t.total_sales, 2) AS DECIMAL(8,2))
FROM agg a CROSS JOIN total t;

DROP TABLE IF EXISTS ads_channel_sales;
CREATE TABLE ads_channel_sales (
    channel          STRING COMMENT '销售渠道',
    order_count      BIGINT,
    total_quantity   BIGINT,
    gross_amount     DECIMAL(18,2),
    discount_amount  DECIMAL(18,2),
    sales_amount     DECIMAL(18,2),
    avg_order_value  DECIMAL(18,2),
    sales_share_pct  DECIMAL(8,2)
) COMMENT 'ADS 渠道销售结构' STORED AS ORC;

WITH agg AS (
    SELECT channel, SUM(order_count) AS order_count, SUM(total_quantity) AS total_quantity,
           SUM(gross_amount) AS gross_amount, SUM(discount_amount) AS discount_amount,
           SUM(sales_amount) AS sales_amount
    FROM dws_sales_daily GROUP BY channel
), total AS (SELECT SUM(sales_amount) AS total_sales FROM dws_sales_daily)
INSERT OVERWRITE TABLE ads_channel_sales
SELECT a.channel, a.order_count, a.total_quantity, a.gross_amount, a.discount_amount, a.sales_amount,
       CAST(ROUND(a.sales_amount / a.order_count, 2) AS DECIMAL(18,2)),
       CAST(ROUND(a.sales_amount * 100 / t.total_sales, 2) AS DECIMAL(8,2))
FROM agg a CROSS JOIN total t;

DROP TABLE IF EXISTS ads_payment_sales;
CREATE TABLE ads_payment_sales (
    payment_method   STRING COMMENT '支付方式',
    order_count      BIGINT,
    total_quantity   BIGINT,
    gross_amount     DECIMAL(18,2),
    discount_amount  DECIMAL(18,2),
    sales_amount     DECIMAL(18,2),
    avg_order_value  DECIMAL(18,2),
    sales_share_pct  DECIMAL(8,2)
) COMMENT 'ADS 支付方式结构' STORED AS ORC;

WITH agg AS (
    SELECT payment_method, SUM(order_count) AS order_count, SUM(total_quantity) AS total_quantity,
           SUM(gross_amount) AS gross_amount, SUM(discount_amount) AS discount_amount,
           SUM(sales_amount) AS sales_amount
    FROM dws_sales_daily GROUP BY payment_method
), total AS (SELECT SUM(sales_amount) AS total_sales FROM dws_sales_daily)
INSERT OVERWRITE TABLE ads_payment_sales
SELECT a.payment_method, a.order_count, a.total_quantity, a.gross_amount, a.discount_amount, a.sales_amount,
       CAST(ROUND(a.sales_amount / a.order_count, 2) AS DECIMAL(18,2)),
       CAST(ROUND(a.sales_amount * 100 / t.total_sales, 2) AS DECIMAL(8,2))
FROM agg a CROSS JOIN total t;

DROP TABLE IF EXISTS ads_category_region_sales;
CREATE TABLE ads_category_region_sales (
    category        STRING COMMENT '商品类别',
    region          STRING COMMENT '收货大区',
    order_count     BIGINT,
    total_quantity  BIGINT,
    gross_amount    DECIMAL(18,2),
    discount_amount DECIMAL(18,2),
    sales_amount    DECIMAL(18,2),
    avg_order_value DECIMAL(18,2)
) COMMENT 'ADS 类别×地区交叉销售矩阵' STORED AS ORC;

INSERT OVERWRITE TABLE ads_category_region_sales
SELECT category, region, SUM(order_count), SUM(total_quantity), SUM(gross_amount), SUM(discount_amount),
       SUM(sales_amount), CAST(ROUND(SUM(sales_amount) / SUM(order_count), 2) AS DECIMAL(18,2))
FROM dws_sales_daily
GROUP BY category, region;

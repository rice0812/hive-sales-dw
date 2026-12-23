-- 分层对账与 ADS 主题结果查询。查询只读，不修改数仓数据。
USE sales_dw;

SELECT 'ODS_RAW_ROWS' AS metric, COUNT(*) AS value FROM ods_sales_raw;
SELECT 'DWD_CLEAN_STATS' AS section;
SELECT COUNT(*) AS clean_rows, COUNT(DISTINCT order_id) AS distinct_orders, SUM(quantity) AS total_qty,
       CAST(SUM(gross_amount) AS DECIMAL(18,2)) AS gross_amount,
       CAST(SUM(discount_amount) AS DECIMAL(18,2)) AS discount_amount,
       CAST(SUM(sales_amount) AS DECIMAL(18,2)) AS sales_amount,
       CAST(ROUND(SUM(sales_amount) / COUNT(*), 2) AS DECIMAL(18,2)) AS avg_order_value
FROM dwd_sales_detail;
SELECT 'DWS_VS_DWD' AS section;
SELECT COUNT(*) AS dws_rows, SUM(order_count) AS order_sum, SUM(total_quantity) AS qty_sum,
       CAST(SUM(gross_amount) AS DECIMAL(18,2)) AS gross_sum,
       CAST(SUM(discount_amount) AS DECIMAL(18,2)) AS discount_sum,
       CAST(SUM(sales_amount) AS DECIMAL(18,2)) AS sales_sum
FROM dws_sales_daily;

SELECT 'ADS_OVERVIEW' AS section;
SELECT * FROM ads_sales_overview;
SELECT 'ADS_CATEGORY' AS section;
SELECT category, order_count, total_quantity, sales_amount, avg_order_value, sales_share_pct
FROM ads_category_sales ORDER BY sales_amount DESC;
SELECT 'ADS_REGION' AS section;
SELECT region, order_count, total_quantity, sales_amount, avg_order_value, sales_share_pct
FROM ads_region_sales ORDER BY sales_amount DESC;
SELECT 'ADS_CHANNEL' AS section;
SELECT channel, order_count, total_quantity, sales_amount, avg_order_value, sales_share_pct
FROM ads_channel_sales ORDER BY sales_amount DESC;
SELECT 'ADS_PAYMENT' AS section;
SELECT payment_method, order_count, sales_amount, sales_share_pct
FROM ads_payment_sales ORDER BY sales_amount DESC;
SELECT 'ADS_TABLE_COUNTS' AS section;
SELECT 'ads_sales_overview', COUNT(*) FROM ads_sales_overview
UNION ALL SELECT 'ads_daily_sales', COUNT(*) FROM ads_daily_sales
UNION ALL SELECT 'ads_category_sales', COUNT(*) FROM ads_category_sales
UNION ALL SELECT 'ads_region_sales', COUNT(*) FROM ads_region_sales
UNION ALL SELECT 'ads_channel_sales', COUNT(*) FROM ads_channel_sales
UNION ALL SELECT 'ads_payment_sales', COUNT(*) FROM ads_payment_sales
UNION ALL SELECT 'ads_category_region_sales', COUNT(*) FROM ads_category_region_sales;
SELECT 'ADS_DAILY' AS section;
SELECT dt, order_count, sales_amount, avg_order_value FROM ads_daily_sales ORDER BY dt;
SELECT 'ADS_TOP_CATEGORY_REGION' AS section;
SELECT category, region, order_count, sales_amount, avg_order_value
FROM ads_category_region_sales ORDER BY sales_amount DESC LIMIT 10;

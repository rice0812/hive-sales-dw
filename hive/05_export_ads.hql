-- 将 ADS 主题表导出为统一的 TSV 接口文件，供 HBase Java API 装载器读取。
-- 本地目录位于运行 Hive CLI 的 hadoop1；HBase Loader 运行在同一节点。
USE sales_dw;
SET hive.execution.engine=mr;
SET hive.exec.mode.local.auto=false;

INSERT OVERWRITE LOCAL DIRECTORY '/export/data/bigdata-course/ads_export'
ROW FORMAT DELIMITED FIELDS TERMINATED BY '\t'
SELECT metric_type, dim1, dim2, period, orders, qty, gross, discount, sales, aov
FROM (
    SELECT 'overview' AS metric_type, 'ALL' AS dim1, 'ALL' AS dim2, 'ALL' AS period,
           total_order_count AS orders, total_quantity AS qty, gross_amount AS gross,
           discount_amount AS discount, sales_amount AS sales, avg_order_value AS aov
    FROM ads_sales_overview
    UNION ALL
    SELECT 'daily', 'ALL', 'ALL', dt, order_count, total_quantity, gross_amount,
           discount_amount, sales_amount, avg_order_value
    FROM ads_daily_sales
    UNION ALL
    SELECT 'category', category, 'ALL', 'ALL', order_count, total_quantity,
           gross_amount, discount_amount, sales_amount, avg_order_value
    FROM ads_category_sales
    UNION ALL
    SELECT 'region', region, 'ALL', 'ALL', order_count, total_quantity,
           gross_amount, discount_amount, sales_amount, avg_order_value
    FROM ads_region_sales
    UNION ALL
    SELECT 'channel', channel, 'ALL', 'ALL', order_count, total_quantity,
           gross_amount, discount_amount, sales_amount, avg_order_value
    FROM ads_channel_sales
    UNION ALL
    SELECT 'payment', payment_method, 'ALL', 'ALL', order_count, total_quantity,
           gross_amount, discount_amount, sales_amount, avg_order_value
    FROM ads_payment_sales
    UNION ALL
    SELECT 'category_region', category, region, 'ALL', order_count, total_quantity,
           gross_amount, discount_amount, sales_amount, avg_order_value
    FROM ads_category_region_sales
) ads_export_rows;

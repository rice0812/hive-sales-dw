-- ODS：外部表直接映射 HDFS 分区原始 CSV，全部字段保持 STRING，避免加载时丢失脏数据。
USE sales_dw;
SET hive.execution.engine=mr;
SET hive.exec.mode.local.auto=false;
DROP TABLE IF EXISTS ods_sales_raw;
CREATE EXTERNAL TABLE ods_sales_raw (
    order_id        STRING COMMENT '订单号（原始文本）',
    order_date      STRING COMMENT '下单日期（原始文本）',
    order_time      STRING COMMENT '下单时间（原始文本）',
    category        STRING COMMENT '商品类别（原始文本）',
    product_id      STRING COMMENT '商品编码（原始文本）',
    region          STRING COMMENT '收货大区（原始文本）',
    channel         STRING COMMENT '销售渠道（原始文本）',
    payment_method  STRING COMMENT '支付方式（原始文本）',
    quantity        STRING COMMENT '数量（原始文本）',
    unit_price      STRING COMMENT '单价（原始文本）',
    discount_amount STRING COMMENT '优惠金额（原始文本）',
    sales_amount    STRING COMMENT '实付金额（原始文本）'
)
COMMENT '电商销售原始层：HDFS 路径 /ods/sales/dt=.../category=...'
PARTITIONED BY (pt_dt STRING, pt_category STRING)
ROW FORMAT DELIMITED FIELDS TERMINATED BY ','
STORED AS TEXTFILE
LOCATION '/ods/sales'
TBLPROPERTIES ('skip.header.line.count'='1', 'serialization.encoding'='UTF-8');

-- 从 HDFS 目录发现 dt/category 分区，仅更新元数据，不移动原始文件。
MSCK REPAIR TABLE ods_sales_raw;

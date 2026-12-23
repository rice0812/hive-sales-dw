-- 初始化项目数据库。重复执行时只重建数仓元数据，不删除 HDFS 上的外部原始数据。
USE default;
DROP DATABASE IF EXISTS sales_dw CASCADE;
CREATE DATABASE IF NOT EXISTS sales_dw
COMMENT '电商销售主题数据仓库：ODS/DWD/DWS/ADS'
LOCATION '/user/hive/warehouse/sales_dw.db';

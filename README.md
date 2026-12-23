# 基于 Hive 与 HBase 的电商销售数据仓库设计与实现

**《大数据开发技术Ⅰ》课程设计 · 项目三 · 六人小组**

[总结报告](docs/项目总结报告.docx) · [汇报 PPT](docs/项目汇报.pptx) · [实现与实测证据](docs/evidence/final/) · [交互式仪表盘](#7-交互式数据驾驶舱)

本项目面向电商销售结构化数据，在 Windows 宿主机的 VMware Workstation Pro 三节点集群上，使用 **HDFS、Hive on MapReduce / YARN、HBase、ZooKeeper** 完成从数据生成、分区接入、四层数仓建模到列式查询服务的完整闭环。数据由固定随机种子生成，仅用于课程设计，不代表真实经营数据。

> **项目状态：已在本机真实三节点集群完成最终重建与核验。** DWD、DWS、ADS、导出和 Java 装载阶段均返回 0；七张 ADS 表共 94 行与 HBase 的 94 行逐项核对一致。另提供基于最终 ADS 导出的本地交互式仪表盘，用于现场演示与答辩可视化。

![电商销售数仓分层架构](docs/figures/architecture.png)

## 1. 项目范围与任务

项目严格围绕实施方案中的**项目三**展开，不增加课程要求之外的平台或在线服务：

- 按 `pt_dt × pt_category` 组织原始 CSV 分区，共 30 天、194 个分区文件、60,780 条原始记录；
- 在 Hive 中完成 **ODS → DWD → DWS → ADS** 四层建模，计算交给 YARN 上的 MapReduce 引擎，而非本地模式；
- ADS 只从 DWS 派生七类主题，统一导出后经 **HBase Java API** 写入列族表 `ads_sales_metrics`；
- 用 HBase Shell 的总体 Get、维度前缀 Scan、日期范围 Scan 和全表 count 展示查询结果；
- 交付物为代码、总结报告、汇报 PPT、Git 主页、运行证据与演示准备文档；另以本地交互式仪表盘把最终 ADS 结果转化为可筛选、可排序、可钻取的可视化界面，不引入新的数据平台、在线服务或第三方前端依赖。

## 2. 最终实测结果

以下均为修复缺陷并全量重建后的最终值；原始导出片段在 [output/export](output/export/)，原始运行回显在 [docs/evidence/final](docs/evidence/final/)。

| 项目 | 最终实测 |
| --- | ---: |
| ODS 原始记录 / 分区文件 | 60,780 条 / 194 个 |
| 生成时注入的正常复制记录、非法记录 | 600 条、180 条 |
| DWD 有效明细 / 唯一订单 | 60,000 条 / 60,000 |
| 销售件数 | 172,882 件 |
| 折前金额 `gross_amount` | 123,851,644.02 元 |
| 优惠金额 `discount_amount` | 9,107,795.85 元 |
| 实付金额 `sales_amount` | **114,743,848.17 元** |
| 整体客单价 `aov` | 1,912.40 元 |
| 整体优惠率 | 7.35% |
| ADS / HBase 行数 | 7 主题、94 行 / 94 行 |
| HBase 指标单元格 | 94 × 6 = 564 个 `m` 族指标，另写 `i:updated_at` |
| 最终阶段耗时 | DWD 63 秒、DWS 54 秒、ADS 423 秒、导出 42 秒、Java 装载约 3 秒 |

**分层对账结论：** ODS 60,780 − DWD 60,000 = 780，与注入的 600 条重复和 180 条非法样本相符。DWD、DWS、ADS 的订单数、件数、折前、优惠、实付逐项可加对账一致；ADS 七主题合计 94 行，HBase 装载 94 行、失败 0，回查值与 Hive 结果及 [docs/metrics.json](docs/metrics.json) 一致。

## 3. 分层、存储与指标口径

| 层 | 对象 | 存储与粒度 | 职责 |
| --- | --- | --- | --- |
| ODS | `sales_dw.ods_sales_raw` | 外部表，TEXTFILE；`pt_dt, pt_category` 分区，`MSCK REPARTITION` 发现分区 | 12 个源字段原样保留为 STRING，原始 CSV 不移动、不覆盖 |
| DWD | `sales_dw.dwd_sales_detail` | ORC + SNAPPY，动态分区 `dt`，一行一笔有效订单商品明细 | 标准化、合法性校验、按订单号去重，金额用 DECIMAL |
| DWS | `sales_dw.dws_sales_daily` | ORC + SNAPPY，按 `dt` 分区；粒度 `日期 × 类别 × 地区 × 渠道 × 支付` | 沉淀订单数、件数、折前额、优惠额、实付额、客单价，供多主题复用 |
| ADS | 七张应用主题表 | ORC 小表：总体 1、日 30、类别 6、地区 7、渠道 4、支付 4、类别×地区 42 | 总览、趋势、结构、占比及交叉矩阵 |
| 服务 | HBase `ads_sales_metrics` | RowKey `metric_type\|dim1\|dim2\|period`；列族 `m`（六指标）、`i`（`updated_at`） | 确定性行键支持小结果集的 Get、前缀过滤与日期范围 Scan |

核心口径：

- `gross_amount = quantity × unit_price`；`sales_amount = gross_amount − discount_amount`，定点小数保留两位；
- 订单数 `COUNT(*)`、销售件数 `SUM(quantity)`、客单价 `ROUND(SUM(sales_amount) / COUNT(*), 2)`；
- 优惠率 `ROUND(SUM(discount_amount) × 100 / SUM(gross_amount), 2)`；各维度占比用该维度实付额 ÷ 全周期实付额。

清洗规则：商品编码先去空格再大写，校验 `^P[A-Z]{2}[0-9]{3}$`；渠道原始 `APP/MINIAPP/PC/STORE` 归一为 `APP/小程序/PC商城/线下门店`；支付别名 `UNIONPAY/银联云闪付` 归一为 `云闪付`；校验空值、日期与分区一致、合法时间、字典值、正整数数量、正单价、非负优惠、优惠不大于折前额、实付=折前−优惠等。过滤后按订单号分区、按订单时间与商品编码排序取 `ROW_NUMBER() = 1` 去重。

## 4. 关键缺陷与回归：从 55,305 到 60,000

第一次全链路执行后，DWD 仅有 55,305 条，与 ODS 差值 5,475 条，明显大于预期 780 条。小组没有直接修改目标数字，而是从最终写入日志中的**拒绝原因**与**原始渠道分布**排查，定位到原始合法值 `MINIAPP` 未命中标准化的“小程序”分支。按原逻辑，4,745 条合法小程序订单被静默过滤。

修复方式是在前端标准化分支显式补全 `WHEN 'MINIAPP' THEN '小程序'`，随后重新执行 DWD→DWS→ADS→导出→装载→核验。最终 DWD 恢复 60,000 条，订单数、件数、折前、优惠、实付与 DWS/ADS/HBase 全部对账通过。这道题也解释了为什么本项目不只看“脚本有没有报错”：**退出码为 0 不等于数据口径正确，要同时看记录数、唯一性、金额与拒绝分布。**

## 5. 结果解读

- **品类结构：** 数码家电实付 84,683,148.14 元，占 73.80%，贡献最高；服饰鞋包 10.44%、美妆个护 7.80%、家居日用 4.53%、食品生鲜 2.61%、图书文娱 0.83%。
- **日销售趋势：** 30 天每天均为 2,000 笔有效订单；12 月 12 日达到峰值 5,014,240.97 元（501.42 万元），12 月 7 日低谷 3,281,792.69 元（328.18 万元），波动来自件数与客单价变化。
- **渠道结构：** APP 实付占 46.16%、小程序 23.35%、PC 商城 20.40%、线下门店 10.09%；线下门店客单价 1,945.30 元相对最高。

![品类经营结构](docs/figures/category_sales.png)

![日销售趋势](docs/figures/daily_sales.png)

## 6. HBase 查询服务证据

`ads_sales_metrics` 的 `m` 族字段为 `orders, qty, gross, discount, sales, aov`，`i:updated_at` 记录 Java 装载时间。最终 Shell 回显（完整内容见 [hbase_verify.log](docs/evidence/final/hbase_verify.log)）：

| 查询 | 验证结果 |
| --- | --- |
| `get 'ads_sales_metrics','overview\|ALL\|ALL\|ALL'` | 返回 1 行；orders=60000、qty=172882、sales=114743848.17、aov=1912.40，与 Hive 总体一致 |
| `scan ... {ROWPREFIXFILTER => 'category\|', COLUMNS => ['m:sales','m:aov'], FORMATTER => 'toString'}` | 返回 6 行；中文类别键和金额正确显示 |
| 数码家电 × 地区前缀 Scan | 返回 7 个地区行，可加总回该品类与总体 |
| APP、PC 商城、小程序、线下门店渠道 Scan | 各返回 4 行的指标，其中 APP 27,796 单、约 5,296.10 万元 |
| 日期范围 `STARTROW=daily\|ALL\|ALL\|2026-12-10`、`STOPROW=...2026-12-15` | 仅返回 12-10 至 12-14 共 5 行，证明范围边界不含 STOPROW |
| `count 'ads_sales_metrics'` | 94 行 |

![HBase Shell 最终查询回显](docs/figures/hbase_query_terminal.png)

> 说明：最初一次 HBase 校验读到过修复前的小程序数值（55,305/1912.26 等），该次输出仅用于诊断，已不作为交付证据；仓库和报告只采用修复后最终重建结果。

## 7. 交互式数据驾驶舱

**数仓透镜 · Sales Data Lens** 是项目内置的本地 Web 仪表盘。它不重新计算业务口径，而是只读最终 ADS 导出的七个 TSV 文件；启动及手动刷新时由 Python `Decimal` 定点复算 **22/22 项对账**，通过后才向前端提供数据。页面中的筛选、提示框、切换和图表重绘是浏览器实时响应；业务数据本身是最终导出快照，并非实时流。

![交互式数据驾驶舱 · 经营总览](docs/figures/dashboard_overview.png)

### 7.1 在 PyCharm 中随时展示

用 PyCharm 打开 `E:\Code\hive-sales-dw`，项目解释器为 `.venv`（Python 3.12）；右上角运行配置下拉框选择 **答辩06｜交互式数据驾驶舱**，点击运行。配置会自动执行 `dashboard/app.py --open`，终端显示地址与对账状态，浏览器打开 <http://127.0.0.1:8765>。演示时保持该运行窗口开启；结束按红色停止按钮。也可以使用“答辩00｜演示流程总览”查看演示顺序。

命令行等价方式（仅使用 Python 标准库，无需安装前端依赖）：

```powershell
.\.venv\Scripts\python.exe .\dashboard\app.py --open
# 8765 被占用时改用其他端口
.\.venv\Scripts\python.exe .\dashboard\app.py --port 8766 --open
# 只读复算，不启动服务
.\.venv\Scripts\python.exe .\dashboard\app.py --check
```

### 7.2 六个交互视图

| 视图 | 可以现场展示的交互 | 真实数据依据 |
| --- | --- | --- |
| 经营总览 | 实付/折前/优惠/客单/件数/订单切换日趋势；点环形图或图例聚焦单一品类，再点取消；悬停/键盘聚焦折线峰谷看逐日提示 | 总体、30 日趋势、六品类；数码家电占实付 73.80% |
| 销售趋势 | 近 7 日、近 14 日、全周期 30 日、自定义起止日期；六项指标切换；悬停查看当日数值；起止倒置自动拉齐 | 独立读取 `daily` 30 行，区间指标按区间实际天数重算，客单价=区间实付÷区间订单 |
| 品类结构 | 点击六品类排行切换右侧画像；展示订单、件数、客单、单均件数、七大区贡献及金额恒等式；点击地区进入联动矩阵 | `category` 6 行与 `category_region` 42 行 |
| 区域矩阵 | 选择七大区、点击 42 个色块或行/列标签；热力色按实付强度映射，右侧画像和品类贡献随之联动，可回到品类全国画像 | 6×7 交叉单元；每行/列边际可回加对应维度与总体 |
| 渠道与支付 | 两个并行的四维结构环形图，点扇区或图例聚焦；查看区间实付、贡献占比、订单/件数、客单价、优惠率 | `channel` 4 行、`payment` 4 行；页面明确两维是分别汇总，不虚拟“渠道×支付”联合分布 |
| 明细探索 | 七主题筛选、关键词搜索、点击数值列升/降序、重置、导出当前筛选与排序后的明细 CSV；列示 94 行全部真实结果 | ADS 统一导出十列 TSV，浏览器内搜索/排序；CSV 为 UTF-8 BOM，可用 Excel 打开 |

页头 **ADS 对账 22/22 通过** 可点击打开口径对账清单；刷新按钮重新读取磁盘上的最终导出并再次校验。所有图表和表格均由 `output/export/` 实时加载的数据驱动，不依赖任何在线 CDN，也没有硬编码经营数字。

### 7.3 演示建议（不影响 6 分钟讲稿）

答辩口播按 [答辩讲稿-6分钟.md](docs/答辩讲稿-6分钟.md) 的 6 个时段与 **18 页** PPT 控制，不设附页；第 8 页“系统设计｜分层建模代码”和第 9 页“系统实现｜核心模块代码”直接节选真实源码，覆盖数据生成与接入、DWD、DWS、ADS、统一导出与 Java 装载、HBase 查询、全链对账和交互仪表盘。若老师要求看系统，可选一段 30 秒以内的路线：**经营总览（切换实付→客单价、点服饰鞋包环形图）→ 销售趋势（近7日）→ 品类结构（点数码家电、点华东进矩阵）→ 明细探索（筛选“华东”、排序、导出）**。这是只读快照的交互演示，不占用数分钟等待 Hive 批作业；完整分层运行日志仍作为真实计算证据留在 `docs/evidence/final/`。

## 8. 目录结构

```text
hive-sales-dw/
├─ data/
│  ├─ raw/                              # 194 个 pt_dt/pt_category 分区的合成 CSV（可重建）
│  └─ generation_manifest.json          # 生成统计、字段与样本/异常规则清单
├─ data-generator/
│  └─ generate_sales_data.py            # 固定种子 20261223 的造数程序
├─ hive/
│  ├─ 00_init.hql                       # 创建 sales_dw 库
│  ├─ 01_ods.hql                        # 外部表、分区、MSCK REPAIR
│  ├─ 02_dwd.hql                        # CTE 标准化、校验、ROW_NUMBER 去重、ORC 动态分区
│  ├─ 03_dws.hql                        # 五维日汇总
│  ├─ 04_ads.hql                        # 七张 ADS 主题表
│  ├─ 05_export_ads.hql                 # 七表 UNION ALL 导出统一 10 列 TSV
│  └─ 06_verify_dw.hql                  # 分层对账与口径检查（只读）
├─ hbase/
│  ├─ 01_create_ads_table.hbase         # 建表、m/i 列族
│  └─ 02_verify_ads.hbase               # 修正后的最终 Get/Scan/count 脚本
├─ hbase-loader/src/main/java/edu/henau/bigdata/hbase/AdsToHBase.java
├─ output/export/                       # 最终 Hive 导出的 7 个 part 文件（共 94 行 TSV）
├─ dashboard/
│  ├─ app.py                            # 仅标准库的本地 HTTP 服务：读最终导出、Decimal 对账、JSON/静态文件
│  └─ static/index.html / styles.css / app.js   # 六视图仪表盘，无第三方库或 CDN；SVG/HTML/CSS/JS
├─ docs/
│  ├─ 项目总结报告.docx / .pdf          # 按课程模板排版，可编辑/预览
│  ├─ 项目汇报.pptx / .pdf              # 按课程模板排版，共 18 页；P8/P9 直接展示 8 个模块的真实源码节选，无附页
│  ├─ 答辩讲稿-6分钟.md                  # 6 人分段计时口播稿与演示要点
│  ├─ metrics.json                      # 由最终导出整理的总体、日、类别、地区、渠道、支付、交叉指标
│  ├─ figures/                          # 架构图、两张分析图、HBase 回显图、仪表盘总览
│  └─ evidence/final/                   # 最终一次真实运行的 UTF-8 日志与耗时
└─ README.md                            # Git 仓库主页与复现入口
```

## 9. 从源码复现

### 9.1 环境

本机实测：VMware Workstation Pro 三台 CentOS 7 虚拟机，`hadoop1` 为主节点（NameNode、ResourceManager、Hive、HBase、ZooKeeper），`hadoop2`、`hadoop3` 为 DataNode/NodeManager。JDK `1.8.0_202`，Hadoop `3.1.3`，Hive `3.1.3`（MapReduce 引擎、Derby 元数据库），HBase `2.4.18`，ZooKeeper `3.5.7`。实验路径示例为 `/export/data/bigdata-course`，根目录下的 `$HBASE_HOME` 需指向实际 HBase 安装目录。

### 9.2 造数、上传与 ODS

```bash
python data-generator/generate_sales_data.py --output data/raw --manifest data/generation_manifest.json
# 将 data/raw 的分区目录放到实验机后执行：
hdfs dfs -mkdir -p /ods/sales
hdfs dfs -put /export/data/bigdata-course/raw/pt_dt=* /ods/sales/
hive -f hive/00_init.hql
hive -f hive/01_ods.hql
```

### 9.3 DWD → DWS → ADS

```bash
hive -f hive/02_dwd.hql
hive -f hive/03_dws.hql
hive -f hive/04_ads.hql
hive -f hive/06_verify_dw.hql
```

DWD/DWS/ADS 显式使用 `hive.execution.engine=mr` 且关闭本地自动模式。若重跑，应通过 YARN UI / Application 记录确认各阶段为集群作业，并对照 ODS/DWD/DWS/ADS 的行数与金额，而不是只检查退出码。

### 9.4 导出、建表、Java 装载与查询

```bash
hive -f hive/05_export_ads.hql
hbase shell -n hbase/01_create_ads_table.hbase

# 实际运行环境中的 HBase 依赖与 client-facing-thirdparty 均须加入 classpath（否则可能缺 slf4j）
export HBASE_HOME=/export/servers/hbase
CP="$HBASE_HOME/conf:$HBASE_HOME/lib/*:$HBASE_HOME/lib/client-facing-thirdparty/*"
javac -encoding UTF-8 -cp "$CP" -d build/classes \
  hbase-loader/src/main/java/edu/henau/bigdata/hbase/AdsToHBase.java
java -cp "build/classes:$CP" edu.henau.bigdata.hbase.AdsToHBase \
  /export/data/bigdata-course/ads_export hadoop1

hbase shell -n hbase/02_verify_ads.hbase
```

装载器过滤 `_SUCCESS`、点开头文件与 `.crc`，逐行校验 10 列后通过 `BufferedMutator` 批量提交。最终 HBase 回显的每行指标值为修复后结果；Hex 转义仅由未指定 `FORMATTER => 'toString'` 的旧调试输出引起，最终脚本已指定字符串格式。

## 10. 交付与答辩准备

### 文档

- [项目总结报告.docx](docs/项目总结报告.docx)：严格保留课程 `.doc` 模板的页面、字体、段落与表格风格，并补全六人分工表、实测表、架构图、结论；同时提供 [PDF 预览](docs/项目总结报告.pdf)。
- [项目汇报.pptx](docs/项目汇报.pptx)：在原始模板 15 页基础上填入项目内容，并增加 3 张真实结果/主题分析/HBase 查询页，共 **18 页**，不设附页；P8 系统设计展示数据生成/ODS、DWD、DWS、ADS 的真实 HiveQL/Python 节选，P9 系统实现展示统一导出/Java 装载、HBase 查询、对账和仪表盘的真实代码节选，同时提供 [PDF 预览](docs/项目汇报.pdf)。
- [答辩讲稿-6分钟.md](docs/答辩讲稿-6分钟.md)：按封面至致谢分为 6 个讲者时段，口播正文目标 **5 分 30 秒**，留有缓冲，正常演练不超过 6 分钟；含现场演示压缩方案与回退证据。

### 必须在答辩前由小组核对或替换的占位信息

文档整理时只收到 6 人小组这一信息，未收到成员真实姓名、学号、班级、指导教师及实验室地点，因此以下个人信息保留占位，未虚构身份：

| 占位项 | 出现位置 | 请替换为 |
| --- | --- | --- |
| 成员一…成员六 / 学号待填 / 班级待填 / 指导教师待填 | 报告封面、分工表；PPT 封面、第 13–14 页 | 真实同学姓名、学号、班级、指导教师；报告与 PPT 同步替换 |
| 软件工程专业 / 年级班级空位 | 报告封面 | 真实专业、年级、班级 |
| 河南农业大学（实验室待填） | 报告封面 | 指导教师确认的实验室地点 |
| 贡献比例 16.67%×5、16.65% | 报告/PPT 分工表 | 小组确认后的比例；当前合计 100% 仅作均分参考 |

> 报告封面日期 2026-12-23 为实际完成/重建日期；PPT 第 1 页同步。模板中的计划安排为课程参考计划，若老师要求与实际排期一致，可在保留表格格式前提下更新“一、项目计划”表。

### Git 仓库主页

公开仓库主页：<https://github.com/rice0812/hive-sales-dw>。仓库默认分支为 `main`，账号为 `rice0812`。本 README 是项目主页入口，包括架构、实测结果、运行方式、证据和文档；仓库内不保存任何密码、访问令牌或私有密钥。

```bash
git clone https://github.com/rice0812/hive-sales-dw.git
cd hive-sales-dw
```

仓库为公开状态，请勿在后续提交中写入真实隐私信息或凭据；提交前可执行 `git status` 与 `git diff --check` 检查。

### 6 分钟答辩与系统演示

1. 提前启动 `hadoop1`、`hadoop2`、`hadoop3` 与 Hadoop/HBase 服务，打开已导出的 PDF/PPT 备份；默认讲述以 PPT 中真实截图和回显为证，不把等待时间较长的批作业放进 6 分钟计时。
2. 若老师要求现场看系统：推荐只读演示 HBase Shell，`hbase shell -n hbase/02_verify_ads.hbase`（或在已启动的 `hbase shell` 中运行 `get`、`list`、`count` 三条命令）。详细命令与压缩讲稿见 [答辩讲稿-6分钟.md](docs/答辩讲稿-6分钟.md)。
3. 演练时用手机计时，口播至致谢 ≤ 5:45；若现场演示超过 30 秒，删去讲稿标注的可选句，确保总时长仍不超过 6:00。
4. 常见问答：RowKey 为何这样设计、Hive on YARN 与本地模式区别、为什么第一次 DWD 少 4,745 条、如何证明 Hive 与 HBase 对账一致、项目局限与改进方向——均可在总结报告、证据日志与本页找到事实依据。

## 11. 已知边界与后续改进

- 当前是课程范围内的离线数仓、HBase 查询服务与本地只读展示仪表盘，不含实时流、权限系统或生产高可用部署；仪表盘的交互重绘与筛选是实时的，但数据是 ADS 最终导出快照，不在浏览器中直接连接 Hive/HBase，也不改写集群数据；
- ADS 七张主题表采用 ORC 小表与统一 TSV 导出，94 行数据适合用 HBase 按行键服务；若数据规模增大，可进一步设计 HBase 预分区、批量导入与缓存，或把 Hive 引擎替换为 Tez/Spark 并治理小文件；
- 数据仅含 2026-12-01 至 2026-12-30 的合成销售，结论用于验证工程链路而非真实商业决策；
- 本仓库不包含任何 SSH 密码、Git 凭证、私有密钥或在线服务密钥；集群地址与实验目录按实际 VMware 实验环境配置。

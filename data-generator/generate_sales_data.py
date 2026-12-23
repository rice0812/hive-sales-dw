#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成可复现的电商订单 CSV，并按 HDFS 的 dt/category 分区落盘。"""
import argparse
import csv
import json
import random
import shutil
from collections import Counter, defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

COLS = [
    "order_id", "order_date", "order_time", "category", "product_id",
    "region", "channel", "payment_method", "quantity", "unit_price",
    "discount_amount", "sales_amount",
]
START_DATE = date(2026, 12, 1)
DAYS = 30
ORDERS_PER_DAY = 2000
SEED = 20261223
EXPECTED_CLEAN = DAYS * ORDERS_PER_DAY

CATEGORIES = [
    ("数码家电", 20, (299.00, 4999.00), "DG", 36),
    ("服饰鞋包", 20, (59.00, 699.00), "FS", 48),
    ("食品生鲜", 22, (9.90, 159.00), "SP", 42),
    ("家居日用", 15, (29.00, 399.00), "JJ", 36),
    ("美妆个护", 15, (39.00, 699.00), "MZ", 30),
    ("图书文娱", 8, (19.80, 129.00), "TS", 30),
]
REGIONS = [("华东", 30), ("华南", 20), ("华北", 16), ("华中", 14),
           ("西南", 10), ("西北", 5), ("东北", 5)]
CHANNELS = [("APP", 46), ("小程序", 24), ("PC商城", 20), ("线下门店", 10)]
PAYMENTS = [("微信支付", 36), ("支付宝", 34), ("银行卡", 18), ("云闪付", 12)]
QUANTITIES = [1, 1, 1, 2, 2, 3, 4, 5, 6]
DISCOUNT_RATES = [Decimal("0"), Decimal("0"), Decimal("0"), Decimal("0.05"),
                  Decimal("0.10"), Decimal("0.15"), Decimal("0.20")]
CENT = Decimal("0.01")


def weighted(rng, pairs):
    return rng.choices([p[0] for p in pairs], weights=[p[1] for p in pairs], k=1)[0]


def money(value):
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def fmt_money(value):
    return f"{money(value):.2f}"


def raw_channel(rng, canonical):
    """合法原始值存在大小写、空格和历史编码差异，由 DWD 标准化。"""
    variants = {
        "APP": ["APP", "app", " APP "],
        "小程序": ["小程序", "miniapp", " MINIAPP "],
        "PC商城": ["PC", "pc", " PC "],
        "线下门店": ["STORE", " store "],
    }
    return rng.choice(variants[canonical])


def raw_payment(rng, canonical):
    if canonical == "云闪付":
        return rng.choice(["云闪付", " 银联云闪付 ", "UNIONPAY"])
    return rng.choice([canonical, f" {canonical} "])


def make_valid_rows(rng):
    rows = []
    seq = 10000001
    for offset in range(DAYS):
        current = START_DATE + timedelta(days=offset)
        ds = current.isoformat()
        # 周末及双十二的订单含更高客单概率，形成可解释的销售波动。
        hot = current.day == 12
        weekend = current.weekday() >= 5
        qty_pool = list(QUANTITIES)
        if hot:
            qty_pool += [4, 5, 6, 6, 8]
        elif weekend:
            qty_pool += [3, 4, 5]
        for _ in range(ORDERS_PER_DAY):
            category, _, price_range, code, product_count = rng.choices(
                CATEGORIES, weights=[c[1] for c in CATEGORIES], k=1)[0]
            product_id = f"P{code}{rng.randint(1, product_count):03d}"
            # 原始明细的数据质量问题由下游清洗处理，合法值也会混有大小写。
            if rng.random() < 0.04:
                product_id = product_id.lower()
            hour = rng.choices(range(24), weights=[
                1, 1, 1, 1, 1, 1, 2, 4, 6, 8, 10, 11, 9, 8, 8, 9, 10, 11, 12, 12, 10, 8, 5, 3
            ], k=1)[0]
            order_time = f"{hour:02d}:{rng.randint(0, 59):02d}:{rng.randint(0, 59):02d}"
            if rng.random() < 0.03:
                order_time = f" {order_time} "
            quantity = rng.choice(qty_pool)
            low, high = price_range
            unit_price = money(rng.uniform(low, high))
            gross = money(unit_price * quantity)
            rate = rng.choice(DISCOUNT_RATES)
            if hot and rng.random() < 0.32:
                rate = Decimal("0.20")
            discount = money(gross * rate)
            sales_amount = money(gross - discount)
            region = weighted(rng, REGIONS)
            if rng.random() < 0.03:
                region = f" {region} "
            rows.append({
                "order_id": str(seq), "order_date": ds, "order_time": order_time,
                "category": category, "product_id": product_id, "region": region,
                "channel": raw_channel(rng, weighted(rng, CHANNELS)),
                "payment_method": raw_payment(rng, weighted(rng, PAYMENTS)),
                "quantity": str(quantity), "unit_price": fmt_money(unit_price),
                "discount_amount": fmt_money(discount),
                "sales_amount": fmt_money(sales_amount),
            })
            seq += 1
    assert len(rows) == EXPECTED_CLEAN and len({r["order_id"] for r in rows}) == EXPECTED_CLEAN
    return rows


def make_bad_rows(rng, start_seq):
    """构造 180 条可单独计数的脏数据；DWD 应全部剔除。"""
    bad = []
    serial = start_seq

    def base():
        nonlocal serial
        ds = (START_DATE + timedelta(days=rng.randrange(DAYS))).isoformat()
        category, _, price_range, code, product_count = rng.choices(
            CATEGORIES, weights=[c[1] for c in CATEGORIES], k=1)[0]
        qty = rng.choice([1, 2, 2, 3])
        price = money(rng.uniform(*price_range))
        gross = money(price * qty)
        discount = money(gross * Decimal("0.10"))
        row = {
            "order_id": str(serial), "order_date": ds,
            "order_time": f"{rng.randint(8, 22):02d}:{rng.randint(0, 59):02d}:00",
            "category": category, "product_id": f"P{code}{rng.randint(1, product_count):03d}",
            "region": weighted(rng, REGIONS),
            "channel": raw_channel(rng, weighted(rng, CHANNELS)),
            "payment_method": raw_payment(rng, weighted(rng, PAYMENTS)),
            "quantity": str(qty), "unit_price": fmt_money(price),
            "discount_amount": fmt_money(discount),
            "sales_amount": fmt_money(gross - discount),
        }
        serial += 1
        return row

    def add(reason, count, mutate):
        for _ in range(count):
            row = base()
            mutate(row)
            bad.append((reason, row))

    add("missing_value", 30, lambda r: r.__setitem__(
        rng.choice(["region", "payment_method", "sales_amount"]), ""))
    add("quantity_nonpositive", 15, lambda r: r.__setitem__("quantity", rng.choice(["0", "-1", "-5"])))
    add("quantity_not_numeric", 10, lambda r: r.__setitem__("quantity", rng.choice(["many", "N/A"])))
    add("unit_price_nonpositive", 10, lambda r: r.__setitem__("unit_price", rng.choice(["0.00", "-9.90"])))
    add("discount_exceeds_gross", 10, lambda r: r.__setitem__(
        "discount_amount", fmt_money(money(r["quantity"]) * money(r["unit_price"]) + Decimal("10.00"))))
    add("sales_mismatch", 30, lambda r: r.__setitem__(
        "sales_amount", fmt_money(money(r["sales_amount"]) + Decimal("35.50"))))
    add("time_invalid", 20, lambda r: r.__setitem__(
        "order_time", rng.choice(["25:10:00", "12:60:00", "not-a-time", "2026-12-01"])))
    add("category_unknown", 20, lambda r: r.__setitem__("category", "未知类别"))
    add("region_unknown", 15, lambda r: r.__setitem__("region", "火星"))
    add("channel_unknown", 10, lambda r: r.__setitem__("channel", "FAX"))
    add("payment_unknown", 10, lambda r: r.__setitem__("payment_method", "积分支付"))
    assert len(bad) == 180
    return bad, serial


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", default=str(Path(__file__).resolve().parents[1] / "data" / "raw"),
                        help="CSV 输出根目录，按 pt_dt=/pt_category= 分区")
    args = parser.parse_args()
    out = Path(args.output).resolve()
    if out.exists():
        shutil.rmtree(out)
    rng = random.Random(SEED)
    valid = make_valid_rows(rng)
    next_seq = 10000001 + len(valid)
    bad, end_seq = make_bad_rows(rng, next_seq)
    assert end_seq == next_seq + 180

    duplicated_indexes = rng.sample(range(len(valid)), 600)
    # 分区文件内写入 header；Hive 外部表设置 skip.header.line.count=1。
    partitions = defaultdict(list)
    for row in valid:
        partitions[(row["order_date"], row["category"])].append(row)
    for reason, row in bad:
        partitions[(row["order_date"], row["category"])].append(row)
    for idx in duplicated_indexes:
        row = valid[idx]
        partitions[(row["order_date"], row["category"])].append(dict(row))

    written = 0
    for (ds, category), rows in sorted(partitions.items()):
        d = out / f"pt_dt={ds}" / f"pt_category={category}"
        d.mkdir(parents=True, exist_ok=True)
        with (d / "sales.csv").open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=COLS, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
            written += len(rows)
    assert written == 60780

    def money_sum(rows, key):
        return float(sum((Decimal(r[key]) for r in rows), Decimal("0")))

    manifest = {
        "generator": "data-generator/generate_sales_data.py", "seed": SEED,
        "date_range": [START_DATE.isoformat(), (START_DATE + timedelta(days=DAYS - 1)).isoformat()],
        "raw_rows": written, "raw_dataset_rows": len(valid) + len(bad), "raw_duplicate_rows": len(duplicated_indexes),
        "partition_file_count": len(partitions), "expected_clean_rows": len(valid),
        "expected_removed": {"duplicates": len(duplicated_indexes), "invalid": len(bad)},
        "invalid_reason_counts": dict(Counter(reason for reason, _ in bad)),
        "clean_expected": {
            "order_count": len(valid),
            "total_quantity": sum(int(r["quantity"]) for r in valid),
            "gross_amount": round(float(sum(
                (money(Decimal(r["unit_price"]) * int(r["quantity"])) for r in valid), Decimal("0"))), 2),
            "discount_amount": round(money_sum(valid, "discount_amount"), 2),
            "sales_amount": round(money_sum(valid, "sales_amount"), 2),
        },
    }
    manifest["clean_expected"]["avg_order_value"] = round(
        manifest["clean_expected"]["sales_amount"] / len(valid), 2)
    manifest_path = Path(__file__).resolve().parents[1] / "data" / "generation_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

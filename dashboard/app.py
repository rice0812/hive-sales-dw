#!/usr/bin/env python3
"""电商销售数据驾驶舱：从 Hive ADS 最终导出读取数据，提供本地交互式仪表盘。

仅使用 Python 标准库。默认地址 http://127.0.0.1:8765 。
数据源为 output/export 下的 7 个 Hive 导出 part 文件（统一 10 列 TSV），
不是前端硬编码的演示数字；启动与每次刷新都会重新读取并复算对账。
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import sys
import threading
import traceback
from typing import Any
from urllib.parse import unquote, urlparse
import webbrowser


APP_DIR = Path(__file__).resolve().parent
ROOT = APP_DIR.parent
STATIC_DIR = APP_DIR / "static"
DEFAULT_EXPORT_DIR = ROOT / "output" / "export"

FIELDS = ("metric_type", "dim1", "dim2", "period", "orders", "qty", "gross", "discount", "sales", "aov")
AMOUNT_FIELDS = ("gross", "discount", "sales", "aov")
ADDITIVE_FIELDS = ("orders", "qty", "gross", "discount", "sales")
CENT = Decimal("0.01")
THEME_SPECS = (
    ("overview", "总体", 1),
    ("daily", "日趋势", 30),
    ("category", "品类", 6),
    ("region", "地区", 7),
    ("channel", "渠道", 4),
    ("payment", "支付", 4),
    ("category_region", "品类×地区", 42),
)


class DataError(RuntimeError):
    """ADS 导出缺失、格式错误或口径校验失败。"""


def _money(value: Decimal) -> str:
    return f"{value:,.2f}"


def _parse_decimal(text: str, field_name: str, source: str, line_no: int) -> Decimal:
    try:
        return Decimal(text)
    except InvalidOperation as exc:
        raise DataError(f"{source}:{line_no} 的 {field_name} 不是合法数值：{text!r}") from exc


def _read_rows(export_dir: Path) -> tuple[list[dict[str, Any]], list[str], str]:
    if not export_dir.is_dir():
        raise DataError(f"找不到 ADS 导出目录：{export_dir}")
    files = sorted(
        p for p in export_dir.iterdir()
        if p.is_file() and not p.name.startswith((".", "_")) and p.suffix not in {".crc"}
    )
    if not files:
        raise DataError(f"ADS 导出目录为空：{export_dir}")
    rows: list[dict[str, Any]] = []
    digest = sha256()
    for path in files:
        raw = path.read_bytes()
        digest.update(path.name.encode("utf-8") + b"\0" + raw)
        for line_no, line in enumerate(raw.decode("utf-8-sig").splitlines(), 1):
            if not line.strip():
                continue
            parts = line.split("\t")
            if len(parts) != len(FIELDS):
                raise DataError(f"{path.name}:{line_no} 应有 {len(FIELDS)} 列，实际 {len(parts)} 列")
            if parts[0] == "metric_type":  # 兼容带表头的导出
                continue
            row: dict[str, Any] = dict(zip(FIELDS, (p.strip() for p in parts)))
            if row["metric_type"] not in {item[0] for item in THEME_SPECS}:
                raise DataError(f"{path.name}:{line_no} 出现未知主题：{row['metric_type']!r}")
            for name in ("orders", "qty"):
                try:
                    row[name] = int(row[name])
                except ValueError as exc:
                    raise DataError(f"{path.name}:{line_no} 的 {name} 不是整数：{row[name]!r}") from exc
            for name in AMOUNT_FIELDS:
                row[name] = _parse_decimal(row[name], name, path.name, line_no)
            rows.append(row)
    return rows, [p.name for p in files], digest.hexdigest()[:12]


def _additive_totals(rows: list[dict[str, Any]]) -> dict[str, Any]:
    totals: dict[str, Any] = {name: 0 for name in ("orders", "qty")}
    totals.update({name: Decimal("0") for name in ("gross", "discount", "sales")})
    for row in rows:
        for name in ADDITIVE_FIELDS:
            totals[name] += row[name]
    return totals


def _check_integrity(rows: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    overall = rows["overview"][0] if rows["overview"] else {}

    counts_ok = all(len(rows[key]) == expected for key, _, expected in THEME_SPECS)
    checks.append({
        "name": "七主题行数与导出清单一致",
        "passed": counts_ok,
        "detail": " · ".join(f"{label} {len(rows[key])}" for key, label, _ in THEME_SPECS),
    })

    for key, label, _ in THEME_SPECS:
        if key == "overview" or not rows[key] or not overall:
            continue
        total = _additive_totals(rows[key])
        ok = all(total[name] == overall[name] for name in ADDITIVE_FIELDS)
        checks.append({
            "name": f"{label}汇总 = 总体指标",
            "passed": ok,
            "detail": f"订单 {total['orders']:,} 笔 · 销售 {total['qty']:,} 件 · 实付 ¥{_money(total['sales'])}",
        })

    # 交叉表的两条边际分别等于品类表、地区表，不允许“只对总数不对维度”。
    for parent, field, cross_field, label in (
        ("category", "dim1", "dim1", "品类"),
        ("region", "dim1", "dim2", "地区"),
    ):
        by_parent = {row[field]: row for row in rows[parent]}
        margins: dict[str, dict[str, Any]] = defaultdict(lambda: {
            "orders": 0, "qty": 0, "gross": Decimal("0"), "discount": Decimal("0"), "sales": Decimal("0")
        })
        for row in rows["category_region"]:
            target = margins[row[cross_field]]
            for name in ADDITIVE_FIELDS:
                target[name] += row[name]
        for key, expected in by_parent.items():
            got = margins.get(key)
            if got is None or any(got[name] != expected[name] for name in ADDITIVE_FIELDS):
                checks.append({
                    "name": f"交叉矩阵的{label}边际 · {key}",
                    "passed": False,
                    "detail": "交叉表汇总与原主题表不一致",
                })
            else:
                checks.append({
                    "name": f"交叉矩阵的{label}边际 · {key}",
                    "passed": True,
                    "detail": f"订单 {got['orders']:,} · 实付 ¥{_money(got['sales'])}",
                })

    rows_ok = all(
        row["gross"] - row["discount"] == row["sales"] and row["sales"] > 0 and row["orders"] > 0
        for group in rows.values() for row in group
    )
    checks.append({
        "name": "全部 94 行满足折前 − 优惠 = 实付",
        "passed": rows_ok,
        "detail": "金额以 Decimal 定点复算，不使用浮点近似比较",
    })
    if overall:
        expected_aov = (overall["sales"] / overall["orders"]).quantize(CENT, rounding=ROUND_HALF_UP)
        aov_ok = expected_aov == overall["aov"]
        checks.append({
            "name": "总体客单价可由实付 ÷ 订单数复算",
            "passed": aov_ok,
            "detail": f"¥{_money(overall['sales'])} ÷ {overall['orders']:,} = ¥{_money(expected_aov)}",
        })
    passed = sum(1 for check in checks if check["passed"])
    return {
        "passed": passed == len(checks) and bool(checks),
        "checks_passed": passed,
        "checks_total": len(checks),
        "checks": checks,
    }


def load_dashboard(export_dir: Path = DEFAULT_EXPORT_DIR) -> dict[str, Any]:
    """读取真实 ADS 导出并返回给浏览器使用的只读数据快照。"""
    raw_rows, source_files, revision = _read_rows(export_dir)
    grouped: dict[str, list[dict[str, Any]]] = {key: [] for key, _, _ in THEME_SPECS}
    for row in raw_rows:
        grouped[row["metric_type"]].append(row)
    if not grouped["overview"]:
        raise DataError("ADS 导出缺少 overview 主题，无法核对总体指标")
    reconciliation = _check_integrity(grouped)
    if not reconciliation["passed"]:
        failed = [check["name"] for check in reconciliation["checks"] if not check["passed"]]
        raise DataError("ADS 导出口径校验未通过：" + "；".join(failed))

    def public(row: dict[str, Any]) -> dict[str, Any]:
        return {
            key: (float(value) if isinstance(value, Decimal) else value)
            for key, value in row.items()
        }

    daily_dates = sorted(row["period"] for row in grouped["daily"])
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    return {
        "meta": {
            "title": "电商销售数据驾驶舱",
            "subtitle": "基于 Hive 与 HBase 的电商销售数据仓库 · 项目三",
            "generated_at": now,
            "period": {"start": daily_dates[0], "end": daily_dates[-1], "days": len(daily_dates)},
            "source": "Hive ADS 最终导出 · output/export（与 HBase ads_sales_metrics 同口径）",
            "source_files": source_files,
            "revision": revision,
            "total_rows": len(raw_rows),
            "themes": [
                {"key": key, "label": label, "count": len(grouped[key]), "expected": expected}
                for key, label, expected in THEME_SPECS
            ],
            "reconciliation": reconciliation,
        },
        "overall": public(grouped["overview"][0]),
        "rows": {
            key: [public(row) for row in grouped[key]]
            for key in grouped
        },
    }


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "SalesDashboard/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:  # 保持 PyCharm 控制台简洁
        return

    def _send(self, status: int, content: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra:
            for key, value in extra.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(content)

    def _json(self, status: int, value: Any) -> None:
        body = json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def do_GET(self) -> None:  # noqa: N802 — BaseHTTPRequestHandler 接口
        path = urlparse(self.path).path
        try:
            if path == "/api/dashboard":
                self._json(200, load_dashboard(self.server.export_dir))  # type: ignore[attr-defined]
                return
            if path == "/api/health":
                data = load_dashboard(self.server.export_dir)  # type: ignore[attr-defined]
                rec = data["meta"]["reconciliation"]
                self._json(200, {
                    "status": "ok" if rec["passed"] else "degraded",
                    "service": "hive-sales-dw-dashboard",
                    "rows": data["meta"]["total_rows"],
                    "themes": len(data["meta"]["themes"]),
                    "checks_passed": rec["checks_passed"],
                    "checks_total": rec["checks_total"],
                    "revision": data["meta"]["revision"],
                })
                return
            if path in ("/", "/index.html"):
                relative = "index.html"
            elif path.startswith("/static/"):
                relative = unquote(path[len("/static/"):])
            elif path == "/favicon.ico":
                relative = "favicon.svg"
            else:
                self._json(404, {"error": "not_found", "path": path})
                return
            candidate = (STATIC_DIR / relative).resolve()
            if not candidate.is_file() or not candidate.is_relative_to(STATIC_DIR.resolve()):
                self._json(404, {"error": "not_found"})
                return
            mime = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
            if mime.startswith("text/") or mime in {"application/javascript", "application/json", "image/svg+xml"}:
                mime += "; charset=utf-8"
            self._send(200, candidate.read_bytes(), mime)
        except DataError as exc:
            self._json(503, {"error": "data_validation_failed", "message": str(exc)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:  # 本地应用：返回可读错误，终端保留异常栈
            traceback.print_exc()
            self._json(500, {"error": "internal_error", "message": type(exc).__name__ + ": " + str(exc)})


class DashboardServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], export_dir: Path = DEFAULT_EXPORT_DIR):
        super().__init__(address, DashboardHandler)
        self.export_dir = export_dir


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认仅本机 127.0.0.1")
    parser.add_argument("--port", type=int, default=8765, help="端口，默认 8765")
    parser.add_argument("--open", action="store_true", dest="open_browser", help="启动后自动打开默认浏览器")
    parser.add_argument("--check", action="store_true", help="只读取真实导出并核对口径，然后退出")
    parser.add_argument("--export-dir", type=Path, default=DEFAULT_EXPORT_DIR, help="ADS 导出目录")
    args = parser.parse_args(argv)

    try:
        data = load_dashboard(args.export_dir)
    except DataError as exc:
        print(f"[数据校验失败] {exc}", file=sys.stderr)
        return 2
    rec = data["meta"]["reconciliation"]
    if args.check:
        print(
            f"ADS 导出 {data['meta']['total_rows']} 行 / {len(data['meta']['themes'])} 主题，"
            f"口径校验 {rec['checks_passed']}/{rec['checks_total']} 通过，"
            f"源快照 {data['meta']['revision']}"
        )
        return 0

    url = f"http://{args.host}:{args.port}"
    try:
        server = DashboardServer((args.host, args.port), args.export_dir)
    except OSError as exc:
        print(f"[启动失败] {exc}\n请确认端口 {args.port} 未被占用，或加 --port 8766 换一个端口。", file=sys.stderr)
        return 1
    print("=" * 64)
    print("电商销售数仓 · 交互式数据驾驶舱")
    print("=" * 64)
    print(f"访问地址：{url}")
    print(f"数据来源：{args.export_dir}（{data['meta']['total_rows']} 行 / {len(data['meta']['themes'])} 主题）")
    print(f"口径校验：{rec['checks_passed']}/{rec['checks_total']} 通过 · 快照 {data['meta']['revision']}")
    print("停止服务：在此窗口按 Ctrl+C，或点 PyCharm 红色停止按钮。")
    print("说明：交互筛选与重绘是实时响应；数据是 ADS 最终导出快照，不是实时流。")
    sys.stdout.flush()
    if args.open_browser:
        threading.Timer(0.7, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Web bridge for FundCrawler-Release.

The original crawler remains unchanged in its module layout. This adapter adds
small-batch, field-profile, and safe resume controls for the Node web service.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import logging
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RESULT_DIR = ROOT / "result"
RESULT_PATH = RESULT_DIR / "result.csv"
sys.path.insert(0, str(ROOT))

from module.constants import TT_BASIC, TT_MS_FULL, TT_STANDARD, log_format
from module.engine import run
from module.result_writer import ResultWriter
from module.target_loader import RetryTargetLoader, WebTargetLoader

FIELDS = {
    "TT_BASIC": TT_BASIC,
    "TT_STANDARD": TT_STANDARD,
    "TT_MS_FULL": TT_MS_FULL,
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the bundled FundCrawler from the web service")
    parser.add_argument("--fields", choices=sorted(FIELDS), default="TT_STANDARD")
    parser.add_argument("--limit", type=int, default=None, help="Only crawl the first N funds")
    parser.add_argument("--resume", action="store_true", help="Skip codes already present in result/result.csv and merge safely")
    return parser.parse_args()


def read_rows(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    if not path.exists():
        return [], []
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return list(reader.fieldnames or []), list(reader)


def merge_result(existing_path: Path, incoming_path: Path) -> None:
    old_headers, old_rows = read_rows(existing_path)
    new_headers, new_rows = read_rows(incoming_path)
    headers = list(dict.fromkeys([*old_headers, *new_headers]))
    if not headers:
        return
    merged: dict[str, dict[str, str]] = {}
    for row in old_rows + new_rows:
        code = (row.get("基金代码") or "").strip()
        if code:
            merged[code] = {header: row.get(header, "") for header in headers}
    RESULT_DIR.mkdir(parents=True, exist_ok=True)
    with existing_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=headers)
        writer.writeheader()
        writer.writerows(merged.values())


async def crawl(args: argparse.Namespace) -> None:
    if args.limit is not None and args.limit < 1:
        raise SystemExit("--limit must be at least 1")
    RESULT_DIR.mkdir(parents=True, exist_ok=True)
    loader = WebTargetLoader(limit=args.limit)
    writer = None
    temporary_path = RESULT_DIR / "result.web-run.csv"
    if args.resume:
        loader = RetryTargetLoader(loader)
        temporary_path.unlink(missing_ok=True)
        writer = ResultWriter(path=str(RESULT_DIR), filename=temporary_path.name, fields=FIELDS[args.fields])
    try:
        await run(loader, fields=FIELDS[args.fields], writer=writer)
    finally:
        if args.resume:
            merge_result(RESULT_PATH, temporary_path)
            temporary_path.unlink(missing_ok=True)


async def main() -> None:
    args = parse_args()
    logging.basicConfig(level=logging.INFO, format=log_format)
    await crawl(args)


if __name__ == "__main__":
    asyncio.run(main())

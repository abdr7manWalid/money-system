"""Weekly read-only sync of the saved Walid and Abdelrahman Tricount."""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from tricount import load_client

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "tricount-config.json"
DATA_PATH = ROOT / "tricount-data.js"
LOG_PATH = ROOT / "scripts" / "tricount-sync.log"


def credentials_path() -> Path:
    env_path = str(os.environ.get("TRICOUNT_CREDENTIALS_PATH") or "").strip()
    if env_path:
        return Path(env_path)
    secret_json = str(os.environ.get("TRICOUNT_CREDENTIALS") or "").strip()
    if secret_json:
        path = Path(os.environ.get("RUNNER_TEMP") or Path.home()) / "tricount_credentials.json"
        path.write_text(secret_json, encoding="utf-8")
        return path
    return Path.home() / ".money-system" / "tricount_credentials.json"


CREDENTIALS_PATH = credentials_path()



def log(message: str) -> None:
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] {message}"
    print(line)
    with LOG_PATH.open("a", encoding="utf-8") as handle:
        handle.write(line + "\n")


def load_config() -> dict:
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def save_config(config: dict) -> None:
    CONFIG_PATH.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def member_name(raw: str) -> str:
    value = " ".join(str(raw or "").split())
    lowered = value.lower()
    if "abdelrahman" in lowered:
        return "Abdelrahman"
    if "walid" in lowered:
        return "Walid"
    return value


def category_id(custom: str) -> str:
    value = str(custom or "").lower()
    if "playstation" in value:
        return "playstation"
    if "tashteeb" in value:
        return "tashteeb"
    return ""


def amount_value(raw) -> float:
    text = str(getattr(raw, "as_abs", raw) or "0")
    number = float(text.split()[0])
    return int(number) if number.is_integer() else round(number, 2)


def fetch_transactions(share_token: str) -> list[dict]:
    CREDENTIALS_PATH.parent.mkdir(parents=True, exist_ok=True)
    client = load_client(CREDENTIALS_PATH)
    tricount = client.get_tricount(share_token)
    members = {member.uuid: member_name(member.display_name) for member in tricount.members}
    rows = []
    for tx in tricount.transactions:
        category = category_id(tx.category_custom)
        if not category:
            continue
        status = str(tx.status)
        if "ACTIVE" not in status:
            continue
        tx_type = "transfer" if "BALANCE" in str(tx.transaction_type) else "expense"
        rows.append(
            {
                "id": str(tx.uuid or tx.id),
                "date": str(tx.date or "")[:10],
                "description": str(tx.description or ""),
                "amount": amount_value(tx.amount),
                "type": tx_type,
                "category": category,
                "paidBy": members.get(tx.membership_uuid_owner, member_name(tx.membership_uuid_owner)),
            }
        )
    rows.sort(key=lambda item: (item["date"], item["id"]), reverse=True)
    return rows


def current_transactions() -> list[dict]:
    text = DATA_PATH.read_text(encoding="utf-8")
    start = text.find("{")
    end = text.rfind("}")
    payload = json.loads(text[start : end + 1])
    return payload.get("transactions") or []


def fingerprint(item: dict) -> tuple:
    return (
        item.get("id") or "",
        item.get("date") or "",
        item.get("description") or "",
        item.get("amount"),
        item.get("type") or "",
        item.get("category") or "",
        item.get("paidBy") or "",
    )


def write_data(config: dict, transactions: list[dict]) -> None:
    payload = {
        "title": config.get("title") or "Walid and Abdelrahman",
        "currency": "EGP",
        "shareUrl": config["shareUrl"],
        "members": ["Walid", "Abdelrahman"],
        "categories": [
            {"id": "playstation", "name": "Playstation"},
            {"id": "tashteeb", "name": "Tashteeb"},
        ],
        "transactions": transactions,
    }
    body = json.dumps(payload, ensure_ascii=False, indent=2)
    DATA_PATH.write_text(f"window.MONEY_SYSTEM_TRICOUNT = {body};\n", encoding="utf-8")


def main() -> int:
    config = load_config()
    share_url = str(config.get("shareUrl") or "").strip()
    share_token = str(config.get("shareToken") or share_url.rstrip("/").split("/")[-1]).strip()
    if not share_token:
        log("Missing Tricount share token.")
        return 1

    latest = fetch_transactions(share_token)
    previous = current_transactions()
    previous_keys = {fingerprint(item) for item in previous}
    latest_keys = {fingerprint(item) for item in latest}
    added = [item for item in latest if fingerprint(item) not in previous_keys]
    removed = [item for item in previous if fingerprint(item) not in latest_keys]

    config["lastSyncedAt"] = datetime.now(timezone.utc).isoformat()
    if added or removed or any(not item.get("id") for item in previous):
        write_data(config, latest)
        save_config(config)
        log(f"Updated Tricount data. Added {len(added)}, removed {len(removed)}.")
        for item in added:
            log(f"New {item['category']} {item['type']}: {item['date']} {item['description']} {item['amount']} paid by {item['paidBy']}")
        return 0

    save_config(config)
    log("No new Playstation or Tashteeb expenses or transfers.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        log(f"Sync failed: {error}")
        raise

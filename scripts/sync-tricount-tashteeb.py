"""Weekly read-only sync of the saved Tashteeb Tricount."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from tricount import load_client

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "tricount-config.json"
DATA_PATH = ROOT / "tricount-tashteeb-data.js"
LOG_PATH = ROOT / "scripts" / "tricount-tashteeb-sync.log"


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

KNOWN_CATEGORIES = [
    {"id": "mahmoud", "name": "Mahmoud"},
    {"id": "materials", "name": "Materials"},
    {"id": "asema", "name": "Asema"},
]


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


def tashteeb_sheet(config: dict) -> dict:
    for sheet in config.get("sheets") or []:
        if sheet.get("id") == "tashteeb":
            return sheet
    return {
        "id": "tashteeb",
        "title": "Tashteeb",
        "shareUrl": "https://tricount.com/tixfsOTWLLTZOaFzDm",
        "shareToken": "tixfsOTWLLTZOaFzDm",
        "dataFile": "tricount-tashteeb-data.js",
    }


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
    if "mahmoud" in value:
        return "mahmoud"
    if "materials" in value:
        return "materials"
    if "asema" in value:
        return "asema"
    slug = re.sub(r"[^a-z0-9]+", "-", value).strip("-")
    return slug


def category_name(custom: str, category: str) -> str:
    known = {item["id"]: item["name"] for item in KNOWN_CATEGORIES}
    if category in known:
        return known[category]
    cleaned = re.sub(r"[^\w\s-]+", "", str(custom or ""), flags=re.UNICODE).strip()
    return cleaned or category.replace("-", " ").title()


def amount_value(raw) -> float:
    text = str(getattr(raw, "as_abs", raw) or "0")
    number = float(text.split()[0])
    return int(number) if number.is_integer() else round(number, 2)


def fetch_sheet(share_token: str) -> tuple[list[dict], list[dict], list[str]]:
    CREDENTIALS_PATH.parent.mkdir(parents=True, exist_ok=True)
    client = load_client(CREDENTIALS_PATH)
    tricount = client.get_tricount(share_token)
    members = {member.uuid: member_name(member.display_name) for member in tricount.members}
    member_names = []
    for member in tricount.members:
        name = member_name(member.display_name)
        if name and name not in member_names:
            member_names.append(name)

    categories = [dict(item) for item in KNOWN_CATEGORIES]
    seen = {item["id"] for item in categories}
    rows = []
    for tx in tricount.transactions:
        status = str(tx.status)
        if "ACTIVE" not in status:
            continue
        custom = str(tx.category_custom or "")
        category = category_id(custom)
        if not category:
            continue
        if category not in seen:
            categories.append({"id": category, "name": category_name(custom, category)})
            seen.add(category)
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
    return rows, categories, member_names or ["Abdelrahman"]


def current_payload() -> dict:
    text = DATA_PATH.read_text(encoding="utf-8")
    start = text.find("{")
    end = text.rfind("}")
    return json.loads(text[start : end + 1])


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


def write_data(sheet: dict, transactions: list[dict], categories: list[dict], members: list[str]) -> None:
    payload = {
        "title": sheet.get("title") or "Tashteeb",
        "currency": "EGP",
        "shareUrl": sheet.get("shareUrl") or "https://tricount.com/tixfsOTWLLTZOaFzDm",
        "members": members,
        "categories": categories,
        "transactions": transactions,
    }
    body = json.dumps(payload, ensure_ascii=False, indent=2)
    DATA_PATH.write_text(f"window.MONEY_SYSTEM_TRICOUNT_TASHTEEB = {body};\n", encoding="utf-8")


def upsert_sheet(config: dict, sheet: dict) -> None:
    sheets = list(config.get("sheets") or [])
    replaced = False
    for index, item in enumerate(sheets):
        if item.get("id") == "tashteeb":
            sheets[index] = sheet
            replaced = True
            break
    if not replaced:
        sheets.append(sheet)
    config["sheets"] = sheets


def main() -> int:
    config = load_config()
    sheet = tashteeb_sheet(config)
    share_url = str(sheet.get("shareUrl") or "").strip()
    share_token = str(sheet.get("shareToken") or share_url.rstrip("/").split("/")[-1]).strip()
    if not share_token:
        log("Missing Tashteeb Tricount share token.")
        return 1

    latest, categories, members = fetch_sheet(share_token)
    previous_payload = current_payload()
    previous = previous_payload.get("transactions") or []
    previous_keys = {fingerprint(item) for item in previous}
    latest_keys = {fingerprint(item) for item in latest}
    added = [item for item in latest if fingerprint(item) not in previous_keys]
    removed = [item for item in previous if fingerprint(item) not in latest_keys]
    categories_changed = (previous_payload.get("categories") or []) != categories

    sheet["lastSyncedAt"] = datetime.now(timezone.utc).isoformat()
    upsert_sheet(config, sheet)
    if added or removed or categories_changed or any(not item.get("id") for item in previous):
        write_data(sheet, latest, categories, members)
        save_config(config)
        log(f"Updated Tashteeb Tricount data. Added {len(added)}, removed {len(removed)}.")
        for item in added:
            log(f"New {item['category']} {item['type']}: {item['date']} {item['description']} {item['amount']} paid by {item['paidBy']}")
        return 0

    save_config(config)
    log("No new Tashteeb expenses.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        log(f"Tashteeb sync failed: {error}")
        raise

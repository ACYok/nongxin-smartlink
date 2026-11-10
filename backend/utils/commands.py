import json
from datetime import datetime, timedelta

from extensions import db
from models import DeviceCommand

COMMAND_TTL_SECONDS = 60
COMMAND_WHITELIST = {
    "set_light": ("state", {"on", "off"}),
    "set_mode": ("mode", {"auto", "manual"}),
    "set_led": ("mode", {"auto", "manual", "off"}),
    "set_fan": ("mode", {"auto", "manual", "off"}),
    "set_pump": ("mode", {"auto", "manual", "off"}),
}


def validate_command(command, params):
    rule = COMMAND_WHITELIST.get(command)
    if not rule:
        return f"不支持的指令: {command}"
    if not isinstance(params, dict):
        return "params 必须是对象"
    key, allowed = rule
    value = params.get(key)
    if value not in allowed:
        return f"{command} 的 {key} 必须是 {' / '.join(sorted(allowed))}"

    ACTUATOR_SPEED_KEY = {"set_led": "brightness", "set_fan": "speed", "set_pump": "speed"}
    speed_key = ACTUATOR_SPEED_KEY.get(command)
    if speed_key and value == "manual":
        speed = params.get(speed_key)
        if not isinstance(speed, int) or isinstance(speed, bool) or not 0 <= speed <= 100:
            return f"{command} 在手动模式下必须提供 0 到 100 的 {speed_key}"
    return None


def enqueue_command(device_id, command, params, now=None):
    now = now or datetime.now()
    row = DeviceCommand(
        device_id=device_id,
        command=command,
        params=json.dumps(params, ensure_ascii=False),
        status="pending",
        created_at=now,
        expires_at=now + timedelta(seconds=COMMAND_TTL_SECONDS),
    )
    db.session.add(row)
    db.session.flush()
    return row


def expire_overdue_commands(device_id=None, now=None):
    now = now or datetime.now()
    query = DeviceCommand.query.filter(
        DeviceCommand.status.in_(("pending", "delivered")),
        DeviceCommand.expires_at <= now,
    )
    if device_id:
        query = query.filter(DeviceCommand.device_id == device_id)
    rows = query.all()
    for row in rows:
        row.status = "expired"
    return len(rows)


def claim_pending_commands(device_id, limit=5, now=None):
    now = now or datetime.now()
    expire_overdue_commands(device_id, now=now)
    rows = (
        DeviceCommand.query.filter(
            DeviceCommand.device_id == device_id,
            DeviceCommand.status == "pending",
            DeviceCommand.expires_at > now,
        )
        .order_by(DeviceCommand.created_at.asc(), DeviceCommand.id.asc())
        .limit(limit)
        .all()
    )
    for row in rows:
        row.status = "delivered"
        row.delivered_at = now
        row.expires_at = now + timedelta(seconds=COMMAND_TTL_SECONDS)
    return rows


def apply_command_acks(acks, now=None):
    now = now or datetime.now()
    applied = 0
    for ack in acks:
        if not isinstance(ack, dict):
            continue
        command_id = ack.get("id")
        status = ack.get("status")
        if not command_id or status not in ("executed", "failed"):
            continue
        row = db.session.get(DeviceCommand, command_id)
        if not row or row.status in ("executed", "failed"):
            continue
        row.status = status
        row.executed_at = now
        row.result = (str(ack.get("message") or "")[:255]) or None
        applied += 1
    return applied

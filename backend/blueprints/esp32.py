from datetime import datetime

from flask import Blueprint, jsonify, request

from extensions import db
from utils.commands import claim_pending_commands
from utils.queries import get_or_create_device
from utils.serializers import serialize_command

esp32_bp = Blueprint("esp32", __name__, url_prefix="/api")


@esp32_bp.route("/esp32/commands", methods=["GET"])
def get_pending_commands():
    device_id = str(request.args.get("device_id") or "").strip()
    if not device_id:
        return jsonify({"status": "error", "msg": "缺少 device_id"}), 400

    now = datetime.now()
    device = get_or_create_device(device_id)
    device.last_heard_at = now
    device.updated_at = now

    rows = claim_pending_commands(device_id, now=now)
    db.session.commit()

    return jsonify(
        {
            "status": "success",
            "data": {"commands": [serialize_command(row) for row in rows]},
        }
    ), 200

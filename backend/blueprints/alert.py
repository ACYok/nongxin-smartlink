from flask import Blueprint, jsonify, request

from models import AlertEvent
from utils.queries import get_device_record
from utils.security import accessible_device_ids, require_device_access
from utils.serializers import serialize_alert

alert_bp = Blueprint("alert", __name__, url_prefix="/api")


@alert_bp.route("/alerts", methods=["GET"])
def get_alerts():
    try:
        device_id = request.args.get("device_id", type=str)
        status = request.args.get("status", "all", type=str)
        limit = max(1, min(request.args.get("limit", 20, type=int), 200))

        query = AlertEvent.query
        if device_id:
            auth_error = require_device_access(get_device_record(device_id))
            if auth_error:
                return auth_error
            query = query.filter(AlertEvent.device_id == device_id)
        else:
            ids = accessible_device_ids()
            if ids is not None:
                query = query.filter(AlertEvent.device_id.in_(ids))
        if status in {"active", "resolved"}:
            query = query.filter(AlertEvent.status == status)

        rows = query.order_by(AlertEvent.started_at.desc()).limit(limit).all()
        return jsonify({"status": "success", "data": [serialize_alert(row) for row in rows]}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500

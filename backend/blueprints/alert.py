from flask import Blueprint, jsonify, request

from models import AlertEvent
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
            query = query.filter(AlertEvent.device_id == device_id)
        if status in {"active", "resolved"}:
            query = query.filter(AlertEvent.status == status)

        rows = query.order_by(AlertEvent.started_at.desc()).limit(limit).all()
        return jsonify({"status": "success", "data": [serialize_alert(row) for row in rows]}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500

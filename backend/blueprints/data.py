from flask import Blueprint, jsonify, request

from models import Device, SensorData
from utils.alerts import build_alerts
from utils.queries import (
    build_history_rows,
    build_sensor_query,
    get_device_record,
    get_latest_threshold,
    get_sensor_summary,
)
from utils.security import accessible_device_ids, require_device_access
from utils.serializers import serialize_sensor_row
from utils.time_utils import format_dt, parse_dt

data_bp = Blueprint("data", __name__, url_prefix="/api")


def _resolve_scope():
    device_id = request.args.get("device_id", type=str)
    if device_id:
        device = get_device_record(device_id)
        auth_error = require_device_access(device)
        if auth_error:
            return None, None, auth_error
        return device_id, None, None

    ids = accessible_device_ids()
    if ids is None:
        ids = [row.device_id for row in Device.query.with_entities(Device.device_id).all()]
    return None, ids, None


@data_bp.route("/data/realtime", methods=["GET"])
def get_realtime_data():
    try:
        device_id, device_ids, auth_error = _resolve_scope()
        if auth_error:
            return auth_error
        latest_data = (
            build_sensor_query(device_id, device_ids=device_ids)
            .order_by(SensorData.server_time.desc())
            .first()
        )
        if not latest_data:
            return jsonify({"status": "error", "msg": "暂无实时数据"}), 404

        latest_threshold = get_latest_threshold(latest_data.device_id)
        alert_list = build_alerts(latest_data, latest_threshold)

        return jsonify(
            {
                "status": "success",
                "data": serialize_sensor_row(latest_data),
                "meta": {
                    "has_active_alerts": bool(alert_list),
                    "alerts": alert_list,
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@data_bp.route("/data/history", methods=["GET"])
def get_history_data():
    try:
        device_id, device_ids, auth_error = _resolve_scope()
        if auth_error:
            return auth_error
        limit = max(1, min(request.args.get("limit", 200, type=int), 2000))
        hours = request.args.get("hours", type=int)
        start_time = parse_dt(request.args.get("start_time"))
        end_time = parse_dt(request.args.get("end_time"))
        granularity = (request.args.get("granularity") or "raw").strip().lower()

        rows, effective_granularity = build_history_rows(
            device_id=device_id,
            hours=hours,
            start_time=start_time,
            end_time=end_time,
            granularity=granularity,
            limit=limit,
            device_ids=device_ids,
        )

        return jsonify(
            {
                "status": "success",
                "filters": {
                    "device_id": device_id,
                    "limit": limit,
                    "hours": hours,
                    "granularity": effective_granularity,
                    "start_time": format_dt(start_time),
                    "end_time": format_dt(end_time),
                },
                "data": {
                    "rows": rows,
                    "series": {
                        "server_time": [item["server_time"] for item in rows],
                        "soil_humidity": [item["soil_humidity"] for item in rows],
                        "env_temperature": [item["env_temperature"] for item in rows],
                        "env_humidity": [item["env_humidity"] for item in rows],
                        "brightness": [item["brightness"] for item in rows],
                        "co2_ppm": [item["co2_ppm"] for item in rows],
                    },
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@data_bp.route("/data/summary", methods=["GET"])
def get_data_summary():
    try:
        device_id, device_ids, auth_error = _resolve_scope()
        if auth_error:
            return auth_error
        hours = request.args.get("hours", type=int)
        start_time = parse_dt(request.args.get("start_time"))
        end_time = parse_dt(request.args.get("end_time"))
        if hours is None and start_time is None and end_time is None:
            hours = 24

        summary = get_sensor_summary(
            device_id=device_id,
            hours=hours,
            start_time=start_time,
            end_time=end_time,
            device_ids=device_ids,
        )

        return jsonify(
            {
                "status": "success",
                "data": {
                    "device_id": device_id,
                    "hours": hours,
                    **summary,
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500

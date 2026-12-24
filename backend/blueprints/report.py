from flask import Blueprint, jsonify, request

from utils.queries import get_device_record
from utils.reports import build_report
from utils.security import accessible_device_ids, require_device_access
from utils.time_utils import format_dt, parse_dt

report_bp = Blueprint("report", __name__, url_prefix="/api")


def _validate_range(granularity, start_time, end_time):
    if granularity == "month":
        months = (end_time.year - start_time.year) * 12 + (end_time.month - start_time.month) + 1
        if months > 120:
            raise ValueError("月报范围不能超过 120 个月")
    elif (end_time - start_time).days > 366:
        raise ValueError("日报范围不能超过 366 天")


@report_bp.route("/report/summary", methods=["GET"])
def get_report_summary():
    try:
        device_id = request.args.get("device_id", type=str)
        granularity = request.args.get("granularity", "day", type=str)
        if granularity not in {"day", "month"}:
            return jsonify({"status": "error", "msg": "granularity 必须是 day 或 month"}), 400

        device_ids = None
        if device_id:
            auth_error = require_device_access(get_device_record(device_id))
            if auth_error:
                return auth_error
        else:
            device_ids = accessible_device_ids()

        start_time = parse_dt(request.args.get("start_time"))
        end_time = parse_dt(request.args.get("end_time"))
        if start_time and end_time and start_time > end_time:
            return jsonify({"status": "error", "msg": "开始时间不能晚于结束时间"}), 400

        report = build_report(device_id, granularity, start_time, end_time, device_ids=device_ids)
        _validate_range(report["granularity"], report["start_time"], report["end_time"])

        return jsonify(
            {
                "status": "success",
                "data": {
                    "device_id": device_id,
                    "granularity": report["granularity"],
                    "start_time": format_dt(report["start_time"]),
                    "end_time": format_dt(report["end_time"]),
                    "rows": report["rows"],
                },
            }
        ), 200
    except ValueError as exc:
        return jsonify({"status": "error", "msg": str(exc)}), 400
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500

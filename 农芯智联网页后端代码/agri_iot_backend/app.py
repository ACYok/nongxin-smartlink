from datetime import datetime, timedelta
import os

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from flask_cors import CORS
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import func

load_dotenv()

app = Flask(__name__)
CORS(app)

DB_NAME = "agri_iot"

app.config["SQLALCHEMY_DATABASE_URI"] = (
    f"mysql+pymysql://{os.getenv('MYSQL_USER')}:{os.getenv('MYSQL_PASSWORD')}"
    f"@{os.getenv('MYSQL_HOST')}:{os.getenv('MYSQL_PORT')}/{DB_NAME}"
    "?charset=utf8mb4"
)
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

db = SQLAlchemy(app)
ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "").strip()


class SensorData(db.Model):
    __tablename__ = "sensor_data"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    device_id = db.Column(db.String(50), nullable=False)
    soil_humidity = db.Column(db.Numeric(5, 1), nullable=False)
    env_temperature = db.Column(db.Numeric(5, 1), nullable=False)
    env_humidity = db.Column(db.Numeric(5, 1), nullable=False)
    brightness = db.Column(db.Integer, nullable=False)
    timestamp = db.Column(db.BigInteger, nullable=False)
    server_time = db.Column(db.DateTime, nullable=False)


class Threshold(db.Model):
    __tablename__ = "thresholds"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    soil_humidity_min = db.Column(db.Numeric(5, 1), default=30.0)
    soil_humidity_max = db.Column(db.Numeric(5, 1), default=70.0)
    env_temp_min = db.Column(db.Numeric(5, 1), default=10.0)
    env_temp_max = db.Column(db.Numeric(5, 1), default=35.0)
    env_humidity_min = db.Column(db.Numeric(5, 1), default=40.0)
    env_humidity_max = db.Column(db.Numeric(5, 1), default=85.0)
    brightness_min = db.Column(db.Integer, default=60)
    updated_time = db.Column(db.DateTime, nullable=False)


class Device(db.Model):
    __tablename__ = "devices"

    device_id = db.Column(db.String(50), primary_key=True)
    display_name = db.Column(db.String(100), nullable=False)
    location = db.Column(db.String(120), nullable=True)
    note = db.Column(db.Text, nullable=True)
    enabled = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime, nullable=False)
    updated_at = db.Column(db.DateTime, nullable=False)


class AlertEvent(db.Model):
    __tablename__ = "alert_events"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    device_id = db.Column(db.String(50), nullable=False)
    metric = db.Column(db.String(50), nullable=False)
    direction = db.Column(db.String(10), nullable=False)
    message = db.Column(db.String(120), nullable=False)
    current_value = db.Column(db.Float, nullable=False)
    threshold_value = db.Column(db.Float, nullable=False)
    status = db.Column(db.String(20), nullable=False, default="active")
    started_at = db.Column(db.DateTime, nullable=False)
    last_seen_at = db.Column(db.DateTime, nullable=False)
    resolved_at = db.Column(db.DateTime, nullable=True)


def format_dt(value):
    return value.strftime("%Y-%m-%d %H:%M:%S") if value else None


def parse_dt(value):
    if not value:
        return None

    normalized = value.strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(normalized, fmt)
        except ValueError:
            continue
    return None


def is_percent_value(value):
    return 0 <= float(value) <= 100


def clamp_percent_float(value):
    return max(0.0, min(100.0, float(value)))


def clamp_percent_int(value):
    return max(0, min(100, int(value)))


def require_admin_token():
    if not ADMIN_TOKEN:
        return None

    provided = request.headers.get("X-Admin-Token", "").strip()
    if provided != ADMIN_TOKEN:
        return jsonify({"status": "error", "msg": "管理员令牌无效或缺失"}), 401
    return None


def build_sensor_query(device_id=None):
    query = SensorData.query
    if device_id:
        query = query.filter(SensorData.device_id == device_id)
    return query


def apply_time_filters(query, hours=None, start_time=None, end_time=None):
    if hours and hours > 0:
        query = query.filter(SensorData.server_time >= datetime.now() - timedelta(hours=hours))
    if start_time:
        query = query.filter(SensorData.server_time >= start_time)
    if end_time:
        query = query.filter(SensorData.server_time <= end_time)
    return query


def get_latest_threshold():
    return Threshold.query.order_by(Threshold.id.desc()).first()


def get_or_create_device(device_id):
    device = Device.query.filter_by(device_id=device_id).first()
    if device:
        return device

    now = datetime.now()
    device = Device(
        device_id=device_id,
        display_name=device_id,
        location="",
        note="",
        enabled=True,
        created_at=now,
        updated_at=now,
    )
    db.session.add(device)
    return device


def get_device_record(device_id):
    return Device.query.filter_by(device_id=device_id).first()


def serialize_threshold(threshold):
    if not threshold:
        return None

    return {
        "soil_humidity_min": clamp_percent_float(threshold.soil_humidity_min),
        "soil_humidity_max": clamp_percent_float(threshold.soil_humidity_max),
        "env_temp_min": float(threshold.env_temp_min),
        "env_temp_max": float(threshold.env_temp_max),
        "env_humidity_min": clamp_percent_float(threshold.env_humidity_min),
        "env_humidity_max": clamp_percent_float(threshold.env_humidity_max),
        "brightness_min": clamp_percent_int(threshold.brightness_min),
        "updated_time": format_dt(threshold.updated_time),
    }


def serialize_sensor_row(row):
    return {
        "id": row.id,
        "device_id": row.device_id,
        "server_time": format_dt(row.server_time),
        "timestamp": int(row.timestamp),
        "soil_humidity": float(row.soil_humidity),
        "env_temperature": float(row.env_temperature),
        "env_humidity": float(row.env_humidity),
        "brightness": int(row.brightness),
    }


def serialize_device(device, sample_count=0, last_upload_time=None):
    if not device:
        return None

    return {
        "device_id": device.device_id,
        "display_name": device.display_name,
        "location": device.location or "",
        "note": device.note or "",
        "enabled": bool(device.enabled),
        "sample_count": int(sample_count),
        "last_upload_time": format_dt(last_upload_time),
        "created_at": format_dt(device.created_at),
        "updated_at": format_dt(device.updated_at),
    }


def serialize_alert(alert):
    end_time = alert.resolved_at or alert.last_seen_at
    duration_seconds = int((end_time - alert.started_at).total_seconds()) if end_time else 0
    return {
        "id": alert.id,
        "device_id": alert.device_id,
        "metric": alert.metric,
        "direction": alert.direction,
        "message": alert.message,
        "current_value": alert.current_value,
        "threshold_value": alert.threshold_value,
        "status": alert.status,
        "started_at": format_dt(alert.started_at),
        "last_seen_at": format_dt(alert.last_seen_at),
        "resolved_at": format_dt(alert.resolved_at),
        "duration_seconds": duration_seconds,
    }


def build_alerts(sensor_row, threshold):
    if not sensor_row or not threshold:
        return []

    alerts = []

    def push_alert(metric, message, current, threshold_value, direction):
        alerts.append(
            {
                "metric": metric,
                "message": message,
                "current": current,
                "threshold": threshold_value,
                "direction": direction,
            }
        )

    soil_humidity = float(sensor_row.soil_humidity)
    env_temperature = float(sensor_row.env_temperature)
    env_humidity = float(sensor_row.env_humidity)
    brightness = int(sensor_row.brightness)

    if soil_humidity < float(threshold.soil_humidity_min):
        push_alert("soil_humidity", "土壤湿度低于下限", soil_humidity, float(threshold.soil_humidity_min), "low")
    elif soil_humidity > float(threshold.soil_humidity_max):
        push_alert("soil_humidity", "土壤湿度高于上限", soil_humidity, float(threshold.soil_humidity_max), "high")

    if env_temperature < float(threshold.env_temp_min):
        push_alert("env_temperature", "环境温度低于下限", env_temperature, float(threshold.env_temp_min), "low")
    elif env_temperature > float(threshold.env_temp_max):
        push_alert("env_temperature", "环境温度高于上限", env_temperature, float(threshold.env_temp_max), "high")

    if env_humidity < float(threshold.env_humidity_min):
        push_alert("env_humidity", "环境湿度低于下限", env_humidity, float(threshold.env_humidity_min), "low")
    elif env_humidity > float(threshold.env_humidity_max):
        push_alert("env_humidity", "环境湿度高于上限", env_humidity, float(threshold.env_humidity_max), "high")

    if brightness <= int(threshold.brightness_min):
        push_alert("brightness", "光敏值低于补光阈值", brightness, int(threshold.brightness_min), "low")

    return alerts


def sync_alert_events(device_id, active_alerts, observed_at):
    unresolved_events = AlertEvent.query.filter_by(device_id=device_id, status="active").all()
    active_by_metric = {alert["metric"]: alert for alert in active_alerts}
    unresolved_by_metric = {event.metric: event for event in unresolved_events}

    for metric, payload in active_by_metric.items():
        event = unresolved_by_metric.get(metric)
        if event:
            event.current_value = payload["current"]
            event.threshold_value = payload["threshold"]
            event.message = payload["message"]
            event.direction = payload["direction"]
            event.last_seen_at = observed_at
        else:
            db.session.add(
                AlertEvent(
                    device_id=device_id,
                    metric=payload["metric"],
                    direction=payload["direction"],
                    message=payload["message"],
                    current_value=payload["current"],
                    threshold_value=payload["threshold"],
                    status="active",
                    started_at=observed_at,
                    last_seen_at=observed_at,
                    resolved_at=None,
                )
            )

    for metric, event in unresolved_by_metric.items():
        if metric not in active_by_metric:
            event.status = "resolved"
            event.resolved_at = observed_at
            event.last_seen_at = observed_at


def get_sensor_summary(device_id=None, hours=None, start_time=None, end_time=None):
    base_query = build_sensor_query(device_id)
    base_query = apply_time_filters(base_query, hours=hours, start_time=start_time, end_time=end_time)

    aggregates = (
        base_query.with_entities(
            func.count(SensorData.id),
            func.avg(SensorData.soil_humidity),
            func.min(SensorData.soil_humidity),
            func.max(SensorData.soil_humidity),
            func.avg(SensorData.env_temperature),
            func.min(SensorData.env_temperature),
            func.max(SensorData.env_temperature),
            func.avg(SensorData.env_humidity),
            func.min(SensorData.env_humidity),
            func.max(SensorData.env_humidity),
            func.avg(SensorData.brightness),
            func.min(SensorData.brightness),
            func.max(SensorData.brightness),
        ).first()
    )

    sample_count = int(aggregates[0] or 0)
    if sample_count == 0:
        return {
            "sample_count": 0,
            "metrics": {},
            "trend": {},
            "latest_data": None,
            "first_data": None,
        }

    latest_data = base_query.order_by(SensorData.server_time.desc()).first()
    first_data = base_query.order_by(SensorData.server_time.asc()).first()

    def metric_summary(avg_value, min_value, max_value, latest_value):
        return {
            "avg": round(float(avg_value), 2) if avg_value is not None else None,
            "min": round(float(min_value), 2) if min_value is not None else None,
            "max": round(float(max_value), 2) if max_value is not None else None,
            "latest": round(float(latest_value), 2) if latest_value is not None else None,
        }

    metrics = {
        "soil_humidity": metric_summary(aggregates[1], aggregates[2], aggregates[3], latest_data.soil_humidity),
        "env_temperature": metric_summary(aggregates[4], aggregates[5], aggregates[6], latest_data.env_temperature),
        "env_humidity": metric_summary(aggregates[7], aggregates[8], aggregates[9], latest_data.env_humidity),
        "brightness": metric_summary(aggregates[10], aggregates[11], aggregates[12], latest_data.brightness),
    }

    def build_trend(start_value, latest_value, tolerance):
        delta = round(float(latest_value) - float(start_value), 2)
        if abs(delta) <= tolerance:
            label = "stable"
        elif delta > 0:
            label = "rising"
        else:
            label = "falling"
        return {"delta": delta, "label": label}

    trend = {
        "soil_humidity": build_trend(first_data.soil_humidity, latest_data.soil_humidity, 0.5),
        "env_temperature": build_trend(first_data.env_temperature, latest_data.env_temperature, 0.3),
        "env_humidity": build_trend(first_data.env_humidity, latest_data.env_humidity, 0.5),
        "brightness": build_trend(first_data.brightness, latest_data.brightness, 5),
    }

    return {
        "sample_count": sample_count,
        "metrics": metrics,
        "trend": trend,
        "latest_data": serialize_sensor_row(latest_data),
        "first_data": serialize_sensor_row(first_data),
    }


@app.route("/api/esp32/upload", methods=["POST"])
def upload_sensor_data():
    try:
        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()
        required_fields = [
            "device_id",
            "soil_humidity",
            "env_temperature",
            "env_humidity",
            "brightness",
            "timestamp",
        ]
        if not all(field in data for field in required_fields):
            return jsonify({"status": "error", "msg": f"缺少必要字段: {required_fields}"}), 400

        if not is_percent_value(data["soil_humidity"]):
            return jsonify({"status": "error", "msg": "土壤湿度必须是 0 到 100 的百分比"}), 400
        if not is_percent_value(data["env_humidity"]):
            return jsonify({"status": "error", "msg": "空气湿度必须是 0 到 100 的百分比"}), 400
        if not is_percent_value(data["brightness"]):
            return jsonify({"status": "error", "msg": "光敏值必须是 0 到 100 的百分比"}), 400

        device = get_or_create_device(data["device_id"])
        device.updated_at = datetime.now()

        new_data = SensorData(
            device_id=data["device_id"],
            soil_humidity=data["soil_humidity"],
            env_temperature=data["env_temperature"],
            env_humidity=data["env_humidity"],
            brightness=data["brightness"],
            timestamp=data["timestamp"],
            server_time=datetime.now(),
        )
        db.session.add(new_data)

        latest_threshold = get_latest_threshold()
        active_alerts = build_alerts(new_data, latest_threshold)
        sync_alert_events(data["device_id"], active_alerts, new_data.server_time)

        db.session.commit()

        if not latest_threshold:
            return jsonify({"status": "error", "msg": "暂无阈值配置"}), 503

        return jsonify(
            {
                "status": "success",
                "msg": "数据上传成功",
                "current_threshold": serialize_threshold(latest_threshold),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@app.route("/api/threshold/get", methods=["GET"])
def get_threshold():
    try:
        latest_threshold = get_latest_threshold()
        if not latest_threshold:
            return jsonify({"status": "error", "msg": "阈值配置不存在"}), 404

        return jsonify({"status": "success", "data": serialize_threshold(latest_threshold)}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@app.route("/api/threshold/history", methods=["GET"])
def get_threshold_history():
    try:
        limit = max(1, min(request.args.get("limit", 10, type=int), 100))
        rows = Threshold.query.order_by(Threshold.id.desc()).limit(limit).all()
        return jsonify({"status": "success", "data": [serialize_threshold(row) for row in rows]}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@app.route("/api/threshold/update", methods=["POST"])
def update_threshold():
    auth_error = require_admin_token()
    if auth_error:
        return auth_error

    try:
        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()
        required_fields = [
            "soil_humidity_min",
            "soil_humidity_max",
            "env_temp_min",
            "env_temp_max",
            "env_humidity_min",
            "env_humidity_max",
            "brightness_min",
        ]
        if not all(field in data for field in required_fields):
            return jsonify({"status": "error", "msg": f"缺少阈值字段: {required_fields}"}), 400

        if data["soil_humidity_min"] >= data["soil_humidity_max"]:
            return jsonify({"status": "error", "msg": "土壤湿度最小值必须小于最大值"}), 400
        if data["env_temp_min"] >= data["env_temp_max"]:
            return jsonify({"status": "error", "msg": "环境温度最小值必须小于最大值"}), 400
        if data["env_humidity_min"] >= data["env_humidity_max"]:
            return jsonify({"status": "error", "msg": "环境湿度最小值必须小于最大值"}), 400

        if not is_percent_value(data["soil_humidity_min"]) or not is_percent_value(data["soil_humidity_max"]):
            return jsonify({"status": "error", "msg": "土壤湿度阈值必须在 0 到 100 之间"}), 400
        if not is_percent_value(data["env_humidity_min"]) or not is_percent_value(data["env_humidity_max"]):
            return jsonify({"status": "error", "msg": "空气湿度阈值必须在 0 到 100 之间"}), 400
        if not is_percent_value(data["brightness_min"]):
            return jsonify({"status": "error", "msg": "光敏补光阈值必须在 0 到 100 之间"}), 400

        new_threshold = Threshold(
            soil_humidity_min=data["soil_humidity_min"],
            soil_humidity_max=data["soil_humidity_max"],
            env_temp_min=data["env_temp_min"],
            env_temp_max=data["env_temp_max"],
            env_humidity_min=data["env_humidity_min"],
            env_humidity_max=data["env_humidity_max"],
            brightness_min=data["brightness_min"],
            updated_time=datetime.now(),
        )
        db.session.add(new_threshold)
        db.session.commit()

        return jsonify(
            {
                "status": "success",
                "msg": "阈值更新成功",
                "updated_data": serialize_threshold(new_threshold),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@app.route("/api/devices", methods=["GET"])
def get_devices():
    try:
        stats_rows = (
            db.session.query(
                SensorData.device_id.label("device_id"),
                func.max(SensorData.server_time).label("last_server_time"),
                func.count(SensorData.id).label("sample_count"),
            )
            .group_by(SensorData.device_id)
            .all()
        )
        stats_by_device = {
            row.device_id: {
                "sample_count": int(row.sample_count or 0),
                "last_upload_time": row.last_server_time,
            }
            for row in stats_rows
        }

        devices = Device.query.order_by(Device.updated_at.desc()).all()
        seen = set()
        payload = []

        for device in devices:
            stats = stats_by_device.get(device.device_id, {})
            payload.append(
                serialize_device(
                    device,
                    sample_count=stats.get("sample_count", 0),
                    last_upload_time=stats.get("last_upload_time"),
                )
            )
            seen.add(device.device_id)

        for device_id, stats in stats_by_device.items():
            if device_id not in seen:
                payload.append(
                    {
                        "device_id": device_id,
                        "display_name": device_id,
                        "location": "",
                        "note": "",
                        "enabled": True,
                        "sample_count": stats["sample_count"],
                        "last_upload_time": format_dt(stats["last_upload_time"]),
                        "created_at": None,
                        "updated_at": None,
                    }
                )

        payload.sort(key=lambda item: item["last_upload_time"] or "", reverse=True)
        return jsonify({"status": "success", "data": payload}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@app.route("/api/devices/<device_id>", methods=["PUT"])
def update_device(device_id):
    auth_error = require_admin_token()
    if auth_error:
        return auth_error

    try:
        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()
        device = get_or_create_device(device_id)

        if "display_name" in data and str(data["display_name"]).strip():
            device.display_name = str(data["display_name"]).strip()
        if "location" in data:
            device.location = str(data["location"]).strip()
        if "note" in data:
            device.note = str(data["note"]).strip()
        if "enabled" in data:
            device.enabled = bool(data["enabled"])

        device.updated_at = datetime.now()
        db.session.commit()

        sample_count = build_sensor_query(device_id).count()
        last_row = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()

        return jsonify(
            {
                "status": "success",
                "msg": "设备信息已更新",
                "data": serialize_device(
                    device,
                    sample_count=sample_count,
                    last_upload_time=last_row.server_time if last_row else None,
                ),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@app.route("/api/device/status", methods=["GET"])
def get_device_status():
    try:
        device_id = request.args.get("device_id", type=str)
        latest_data = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()
        if not latest_data:
            return jsonify({"status": "error", "msg": "暂无设备状态数据"}), 404

        device = get_device_record(latest_data.device_id)
        latest_threshold = get_latest_threshold()
        alert_list = build_alerts(latest_data, latest_threshold)
        sample_count = build_sensor_query(latest_data.device_id).count()
        seconds_since_last_upload = int((datetime.now() - latest_data.server_time).total_seconds())

        return jsonify(
            {
                "status": "success",
                "data": {
                    "device": serialize_device(device, sample_count=sample_count, last_upload_time=latest_data.server_time)
                    if device
                    else {
                        "device_id": latest_data.device_id,
                        "display_name": latest_data.device_id,
                        "location": "",
                        "note": "",
                        "enabled": True,
                        "sample_count": sample_count,
                        "last_upload_time": format_dt(latest_data.server_time),
                        "created_at": None,
                        "updated_at": None,
                    },
                    "online": seconds_since_last_upload <= 20,
                    "seconds_since_last_upload": seconds_since_last_upload,
                    "last_upload_time": format_dt(latest_data.server_time),
                    "sample_count": sample_count,
                    "has_active_alerts": bool(alert_list),
                    "active_alert_count": len(alert_list),
                    "alerts": alert_list,
                    "latest_data": serialize_sensor_row(latest_data),
                    "threshold": serialize_threshold(latest_threshold),
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@app.route("/api/alerts", methods=["GET"])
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


@app.route("/api/data/realtime", methods=["GET"])
def get_realtime_data():
    try:
        device_id = request.args.get("device_id", type=str)
        latest_data = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()
        if not latest_data:
            return jsonify({"status": "error", "msg": "暂无实时数据"}), 404

        latest_threshold = get_latest_threshold()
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


@app.route("/api/data/history", methods=["GET"])
def get_history_data():
    try:
        device_id = request.args.get("device_id", type=str)
        limit = max(1, min(request.args.get("limit", 200, type=int), 2000))
        hours = request.args.get("hours", type=int)
        start_time = parse_dt(request.args.get("start_time"))
        end_time = parse_dt(request.args.get("end_time"))

        query = build_sensor_query(device_id)
        query = apply_time_filters(query, hours=hours, start_time=start_time, end_time=end_time)
        history_list = query.order_by(SensorData.server_time.desc()).limit(limit).all()
        rows = [serialize_sensor_row(item) for item in reversed(history_list)]

        return jsonify(
            {
                "status": "success",
                "filters": {
                    "device_id": device_id,
                    "limit": limit,
                    "hours": hours,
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
                    },
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@app.route("/api/data/summary", methods=["GET"])
def get_data_summary():
    try:
        device_id = request.args.get("device_id", type=str)
        hours = request.args.get("hours", 24, type=int)
        start_time = parse_dt(request.args.get("start_time"))
        end_time = parse_dt(request.args.get("end_time"))

        summary = get_sensor_summary(
            device_id=device_id,
            hours=hours,
            start_time=start_time,
            end_time=end_time,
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


with app.app_context():
    db.create_all()


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.getenv("FLASK_PORT", 5000)),
        debug=(os.getenv("FLASK_ENV") == "development"),
    )

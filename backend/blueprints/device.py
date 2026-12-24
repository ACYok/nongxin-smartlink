from datetime import datetime

from flask import Blueprint, jsonify, request
from sqlalchemy import func

from extensions import db
from models import Device, DeviceCommand, SensorData, User
from utils.alerts import build_alerts
from utils.queries import build_sensor_query, get_device_record, get_latest_threshold
from utils.security import (
    accessible_device_ids,
    current_user,
    is_admin_request,
    require_device_access,
)
from utils.serializers import serialize_command, serialize_device, serialize_sensor_row, serialize_threshold
from utils.time_utils import format_dt

device_bp = Blueprint("device", __name__, url_prefix="/api")


def _username_for(owner_id):
    if not owner_id:
        return None
    user = db.session.get(User, owner_id)
    return user.username if user else None


def _serialize_with_stats(device):
    last_row = build_sensor_query(device.device_id).order_by(SensorData.server_time.desc()).first()
    sample_count = build_sensor_query(device.device_id).count()
    return serialize_device(
        device,
        sample_count=sample_count,
        last_upload_time=last_row.server_time if last_row else None,
        owner_username=_username_for(device.owner_id),
    )


@device_bp.route("/devices", methods=["GET"])
def get_devices():
    try:
        devices_query = Device.query
        if not is_admin_request():
            user = current_user()
            devices_query = devices_query.filter(Device.owner_id == (user.id if user else -1))
        devices = devices_query.order_by(Device.updated_at.desc()).all()

        stats_by_device = {}
        if devices:
            stats_rows = (
                db.session.query(
                    SensorData.device_id.label("device_id"),
                    func.max(SensorData.server_time).label("last_server_time"),
                    func.count(SensorData.id).label("sample_count"),
                )
                .filter(SensorData.device_id.in_([device.device_id for device in devices]))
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

        owner_ids = {device.owner_id for device in devices if device.owner_id}
        usernames = {}
        if owner_ids:
            for user in User.query.filter(User.id.in_(owner_ids)).all():
                usernames[user.id] = user.username

        payload = []
        for device in devices:
            stats = stats_by_device.get(device.device_id, {})
            payload.append(
                serialize_device(
                    device,
                    sample_count=stats.get("sample_count", 0),
                    last_upload_time=stats.get("last_upload_time"),
                    owner_username=usernames.get(device.owner_id),
                )
            )

        payload.sort(key=lambda item: item["last_upload_time"] or "", reverse=True)
        return jsonify({"status": "success", "data": payload}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@device_bp.route("/devices/bind", methods=["POST"])
def bind_device():
    if not request.is_json:
        return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

    data = request.get_json(silent=True) or {}
    device_id = str(data.get("device_id") or "").strip()
    if not device_id:
        return jsonify({"status": "error", "msg": "缺少 device_id"}), 400

    try:
        device = Device.query.with_for_update().filter_by(device_id=device_id).first()
        if not device:
            db.session.rollback()
            return jsonify({"status": "error", "msg": "设备不存在，请先让设备通电联网并上报数据"}), 404

        user = current_user()
        if device.owner_id is not None:
            db.session.rollback()
            if user and device.owner_id == user.id:
                return jsonify({"status": "error", "msg": "该设备已绑定到当前账号"}), 409
            return jsonify({"status": "error", "msg": "该设备已被其他账号绑定"}), 409

        device.owner_id = user.id
        device.updated_at = datetime.now()
        db.session.commit()

        return jsonify(
            {"status": "success", "msg": "设备绑定成功", "data": _serialize_with_stats(device)}
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@device_bp.route("/devices/<device_id>/unbind", methods=["POST"])
def unbind_device(device_id):
    try:
        device = get_device_record(device_id)
        if device is None:
            return jsonify({"status": "error", "msg": "设备不存在"}), 404
        if device.owner_id is None:
            return jsonify({"status": "error", "msg": "设备当前未绑定"}), 409
        auth_error = require_device_access(device)
        if auth_error:
            return auth_error

        device.owner_id = None
        device.updated_at = datetime.now()
        db.session.commit()

        return jsonify(
            {"status": "success", "msg": "设备已解绑", "data": _serialize_with_stats(device)}
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@device_bp.route("/devices/<device_id>", methods=["PUT"])
def update_device(device_id):
    try:
        device = get_device_record(device_id)
        auth_error = require_device_access(device)
        if auth_error:
            return auth_error

        if not request.is_json:
            return jsonify({"status": "error", "msg": "请发送 JSON 格式数据"}), 400

        data = request.get_json()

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

        return jsonify(
            {
                "status": "success",
                "msg": "设备信息已更新",
                "data": _serialize_with_stats(device),
            }
        ), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({"status": "error", "msg": f"服务器错误: {exc}"}), 500


@device_bp.route("/device/status", methods=["GET"])
def get_device_status():
    try:
        device_id = request.args.get("device_id", type=str)
        if device_id:
            device = get_device_record(device_id)
            auth_error = require_device_access(device)
            if auth_error:
                return auth_error
            latest_data = build_sensor_query(device_id).order_by(SensorData.server_time.desc()).first()
        else:
            ids = accessible_device_ids()
            if ids is None:
                ids = [row.device_id for row in Device.query.with_entities(Device.device_id).all()]
            latest_data = (
                build_sensor_query(device_ids=ids).order_by(SensorData.server_time.desc()).first()
                if ids
                else None
            )
            device = None

        if not latest_data:
            return jsonify({"status": "error", "msg": "暂无设备状态数据"}), 404

        if device is None:
            device = get_device_record(latest_data.device_id)
            auth_error = require_device_access(device)
            if auth_error:
                return auth_error

        latest_threshold = get_latest_threshold(latest_data.device_id)
        alert_list = build_alerts(latest_data, latest_threshold)
        sample_count = build_sensor_query(latest_data.device_id).count()
        seconds_since_last_upload = int((datetime.now() - latest_data.server_time).total_seconds())
        last_heard = device.last_heard_at if device.last_heard_at else latest_data.server_time
        seconds_since_last_heard = int((datetime.now() - last_heard).total_seconds())
        latest_command = (
            DeviceCommand.query.filter_by(device_id=latest_data.device_id)
            .order_by(DeviceCommand.id.desc())
            .first()
        )

        return jsonify(
            {
                "status": "success",
                "data": {
                    "device": serialize_device(
                        device,
                        sample_count=sample_count,
                        last_upload_time=latest_data.server_time,
                        owner_username=_username_for(device.owner_id),
                    ),
                    "online": seconds_since_last_heard <= 20,
                    "seconds_since_last_heard": seconds_since_last_heard,
                    "seconds_since_last_upload": seconds_since_last_upload,
                    "last_heard_at": format_dt(last_heard),
                    "last_upload_time": format_dt(latest_data.server_time),
                    "sample_count": sample_count,
                    "has_active_alerts": bool(alert_list),
                    "active_alert_count": len(alert_list),
                    "alerts": alert_list,
                    "latest_data": serialize_sensor_row(latest_data),
                    "threshold": serialize_threshold(latest_threshold),
                    "latest_command": serialize_command(latest_command),
                },
            }
        ), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500

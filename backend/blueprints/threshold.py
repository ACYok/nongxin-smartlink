from datetime import datetime

from flask import Blueprint, jsonify, request

from extensions import db
from models import Threshold
from utils.queries import get_latest_threshold
from utils.security import require_admin
from utils.serializers import serialize_threshold
from utils.validators import is_percent_value

threshold_bp = Blueprint("threshold", __name__, url_prefix="/api")


@threshold_bp.route("/threshold/get", methods=["GET"])
def get_threshold():
    try:
        latest_threshold = get_latest_threshold()
        if not latest_threshold:
            return jsonify({"status": "error", "msg": "阈值配置不存在"}), 404

        return jsonify({"status": "success", "data": serialize_threshold(latest_threshold)}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@threshold_bp.route("/threshold/history", methods=["GET"])
def get_threshold_history():
    try:
        limit = max(1, min(request.args.get("limit", 10, type=int), 100))
        rows = Threshold.query.order_by(Threshold.id.desc()).limit(limit).all()
        return jsonify({"status": "success", "data": [serialize_threshold(row) for row in rows]}), 200
    except Exception as exc:
        return jsonify({"status": "error", "msg": f"查询失败: {exc}"}), 500


@threshold_bp.route("/threshold/update", methods=["POST"])
def update_threshold():
    auth_error = require_admin()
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
            "co2_min",
            "co2_max",
            "brightness_max",
            "pump_max_run_seconds",
            "pump_cooldown_seconds",
        ]
        if not all(field in data for field in required_fields):
            return jsonify({"status": "error", "msg": f"缺少阈值字段: {required_fields}"}), 400

        if data["soil_humidity_min"] >= data["soil_humidity_max"]:
            return jsonify({"status": "error", "msg": "土壤湿度最小值必须小于最大值"}), 400
        if data["env_temp_min"] >= data["env_temp_max"]:
            return jsonify({"status": "error", "msg": "环境温度最小值必须小于最大值"}), 400
        if data["env_humidity_min"] >= data["env_humidity_max"]:
            return jsonify({"status": "error", "msg": "环境湿度最小值必须小于最大值"}), 400

        if data["co2_min"] >= data["co2_max"]:
            return jsonify({"status": "error", "msg": "CO₂ 最小值必须小于最大值"}), 400
        if data["brightness_min"] >= data["brightness_max"]:
            return jsonify({"status": "error", "msg": "补光下限必须小于上限"}), 400
        if not (0 <= data["co2_min"] <= 10000) or not (0 <= data["co2_max"] <= 10000):
            return jsonify({"status": "error", "msg": "CO₂ 阈值必须在 0 到 10000 之间"}), 400
        if not (5 <= data["pump_max_run_seconds"] <= 3600):
            return jsonify({"status": "error", "msg": "单次最长浇水时间必须在 5 到 3600 秒之间"}), 400
        if not (0 <= data["pump_cooldown_seconds"] <= 86400):
            return jsonify({"status": "error", "msg": "浇水冷却间隔必须在 0 到 86400 秒之间"}), 400

        if not is_percent_value(data["soil_humidity_min"]) or not is_percent_value(data["soil_humidity_max"]):
            return jsonify({"status": "error", "msg": "土壤湿度阈值必须在 0 到 100 之间"}), 400
        if not is_percent_value(data["env_humidity_min"]) or not is_percent_value(data["env_humidity_max"]):
            return jsonify({"status": "error", "msg": "空气湿度阈值必须在 0 到 100 之间"}), 400
        if not is_percent_value(data["brightness_min"]):
            return jsonify({"status": "error", "msg": "光敏补光阈值必须在 0 到 100 之间"}), 400
        if not is_percent_value(data["brightness_max"]):
            return jsonify({"status": "error", "msg": "补光上限必须在 0 到 100 之间"}), 400

        new_threshold = Threshold(
            soil_humidity_min=data["soil_humidity_min"],
            soil_humidity_max=data["soil_humidity_max"],
            env_temp_min=data["env_temp_min"],
            env_temp_max=data["env_temp_max"],
            env_humidity_min=data["env_humidity_min"],
            env_humidity_max=data["env_humidity_max"],
            brightness_min=data["brightness_min"],
            co2_min=data["co2_min"],
            co2_max=data["co2_max"],
            brightness_max=data["brightness_max"],
            pump_max_run_seconds=data["pump_max_run_seconds"],
            pump_cooldown_seconds=data["pump_cooldown_seconds"],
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

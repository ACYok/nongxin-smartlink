import json

from .time_utils import format_dt
from .validators import clamp_percent_float, clamp_percent_int


def serialize_threshold(threshold):
    if not threshold:
        return None

    return {
        "device_id": threshold.device_id,
        "soil_humidity_min": clamp_percent_float(threshold.soil_humidity_min),
        "soil_humidity_max": clamp_percent_float(threshold.soil_humidity_max),
        "env_temp_min": float(threshold.env_temp_min),
        "env_temp_max": float(threshold.env_temp_max),
        "env_humidity_min": clamp_percent_float(threshold.env_humidity_min),
        "env_humidity_max": clamp_percent_float(threshold.env_humidity_max),
        "brightness_min": clamp_percent_int(threshold.brightness_min),
        "co2_min": 600 if threshold.co2_min is None else int(threshold.co2_min),
        "co2_max": 1500 if threshold.co2_max is None else int(threshold.co2_max),
        "brightness_max": 80 if threshold.brightness_max is None else clamp_percent_int(threshold.brightness_max),
        "pump_max_run_seconds": 30 if threshold.pump_max_run_seconds is None else int(threshold.pump_max_run_seconds),
        "pump_cooldown_seconds": 600 if threshold.pump_cooldown_seconds is None else int(threshold.pump_cooldown_seconds),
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
        "co2_ppm": None if row.co2_ppm is None else int(row.co2_ppm),
    }


def serialize_device(device, sample_count=0, last_upload_time=None, owner_username=None):
    if not device:
        return None

    return {
        "device_id": device.device_id,
        "owner_id": device.owner_id,
        "owner_username": owner_username,
        "display_name": device.display_name,
        "location": device.location or "",
        "note": device.note or "",
        "enabled": bool(device.enabled),
        "sample_count": int(sample_count),
        "last_upload_time": format_dt(last_upload_time),
        "created_at": format_dt(device.created_at),
        "updated_at": format_dt(device.updated_at),
        "light_state": device.light_state,
        "control_mode": device.control_mode,
        "state_updated_at": format_dt(device.state_updated_at),
        "last_heard_at": format_dt(device.last_heard_at),
        "led_mode": device.led_mode,
        "led_brightness": None if device.led_brightness is None else int(device.led_brightness),
        "fan_mode": device.fan_mode,
        "fan_speed": None if device.fan_speed is None else int(device.fan_speed),
        "pump_mode": device.pump_mode,
        "pump_speed": None if device.pump_speed is None else int(device.pump_speed),
        "actuator_updated_at": format_dt(device.actuator_updated_at),
    }


def serialize_command(row):
    if not row:
        return None
    try:
        params = json.loads(row.params or "{}")
    except (TypeError, ValueError):
        params = {}
    return {
        "id": row.id,
        "device_id": row.device_id,
        "command": row.command,
        "params": params,
        "status": row.status,
        "result": row.result,
        "created_at": format_dt(row.created_at),
        "delivered_at": format_dt(row.delivered_at),
        "executed_at": format_dt(row.executed_at),
        "expires_at": format_dt(row.expires_at),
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

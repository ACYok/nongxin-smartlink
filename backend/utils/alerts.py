from extensions import db
from models import AlertEvent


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

    co2_ppm = getattr(sensor_row, "co2_ppm", None)
    co2_max = getattr(threshold, "co2_max", None)
    if co2_ppm is not None and co2_max is not None and int(co2_ppm) > int(co2_max):
        push_alert("co2_ppm", "CO₂ 浓度高于上限", int(co2_ppm), int(co2_max), "high")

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

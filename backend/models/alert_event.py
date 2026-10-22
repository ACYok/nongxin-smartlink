from extensions import db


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

from extensions import db


class Device(db.Model):
    __tablename__ = "devices"

    device_id = db.Column(db.String(50), primary_key=True)
    owner_id = db.Column(db.Integer, nullable=True, index=True)
    display_name = db.Column(db.String(100), nullable=False)
    location = db.Column(db.String(120), nullable=True)
    note = db.Column(db.Text, nullable=True)
    enabled = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime, nullable=False)
    updated_at = db.Column(db.DateTime, nullable=False)
    light_state = db.Column(db.String(8), nullable=True)
    control_mode = db.Column(db.String(8), nullable=True)
    state_updated_at = db.Column(db.DateTime, nullable=True)
    last_heard_at = db.Column(db.DateTime, nullable=True)
    led_mode = db.Column(db.String(8), nullable=True)
    led_brightness = db.Column(db.Integer, nullable=True)
    fan_mode = db.Column(db.String(8), nullable=True)
    fan_speed = db.Column(db.Integer, nullable=True)
    pump_mode = db.Column(db.String(8), nullable=True)
    pump_speed = db.Column(db.Integer, nullable=True)
    actuator_updated_at = db.Column(db.DateTime, nullable=True)

from extensions import db


class DeviceCommand(db.Model):
    __tablename__ = "device_commands"
    __table_args__ = (
        db.Index("ix_device_commands_device_status", "device_id", "status"),
        db.Index("ix_device_commands_created_at", "created_at"),
    )

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    device_id = db.Column(db.String(50), nullable=False)
    command = db.Column(db.String(32), nullable=False)
    params = db.Column(db.Text, nullable=False)
    status = db.Column(db.String(16), nullable=False, default="pending")
    result = db.Column(db.String(255), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False)
    delivered_at = db.Column(db.DateTime, nullable=True)
    executed_at = db.Column(db.DateTime, nullable=True)
    expires_at = db.Column(db.DateTime, nullable=False)

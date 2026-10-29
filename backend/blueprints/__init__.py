def register_blueprints(app):
    from .upload import upload_bp
    from .threshold import threshold_bp
    from .device import device_bp
    from .alert import alert_bp
    from .data import data_bp
    from .auth import auth_bp
    from .control import control_bp
    from .esp32 import esp32_bp
    from .report import report_bp

    app.register_blueprint(upload_bp)
    app.register_blueprint(threshold_bp)
    app.register_blueprint(device_bp)
    app.register_blueprint(alert_bp)
    app.register_blueprint(data_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(control_bp)
    app.register_blueprint(esp32_bp)
    app.register_blueprint(report_bp)

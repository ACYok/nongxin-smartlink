import os

from dotenv import load_dotenv

load_dotenv()

DB_NAME = os.getenv("MYSQL_DB", "agri_iot")


class Config:
    SQLALCHEMY_DATABASE_URI = (
        f"mysql+pymysql://{os.getenv('MYSQL_USER')}:{os.getenv('MYSQL_PASSWORD')}"
        f"@{os.getenv('MYSQL_HOST')}:{os.getenv('MYSQL_PORT')}/{DB_NAME}"
        "?charset=utf8mb4"
    )
    SQLALCHEMY_TRACK_MODIFICATIONS = False


ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "").strip()
ADMIN_USERNAMES = {
    name.strip() for name in os.getenv("ADMIN_USERNAMES", "").split(",") if name.strip()
}
DEVICE_API_KEY = os.getenv("DEVICE_API_KEY", "").strip()
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS", "http://127.0.0.1:8000,http://localhost:8000"
    ).split(",")
    if origin.strip()
]
SECRET_KEY = os.getenv("SECRET_KEY", "nongxin-smartlink-dev-secret")
FLASK_PORT = int(os.getenv("FLASK_PORT", 5000))
DEBUG = os.getenv("FLASK_ENV") == "development"

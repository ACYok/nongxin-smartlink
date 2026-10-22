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
SECRET_KEY = os.getenv("SECRET_KEY", "nongxin-smartlink-dev-secret")
FLASK_PORT = int(os.getenv("FLASK_PORT", 5000))
DEBUG = os.getenv("FLASK_ENV") == "development"

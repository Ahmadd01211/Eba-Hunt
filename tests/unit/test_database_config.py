from alembic.config import Config as AlembicConfig
from hunt_business.config import alembic_url_value


def test_alembic_url_preserves_percent_encoded_password_characters():
    database_url = "postgresql+asyncpg://hunt:encoded%40password@localhost/hunt_test"
    alembic_config = AlembicConfig()
    alembic_config.set_main_option("sqlalchemy.url", alembic_url_value(database_url))

    assert alembic_config.get_main_option("sqlalchemy.url") == database_url

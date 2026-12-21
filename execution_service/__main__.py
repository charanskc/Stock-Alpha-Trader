import logging
import os

import uvicorn

from .api import JsonFormatter, create_app


handler = logging.StreamHandler()
handler.setFormatter(JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)
app = create_app()
uvicorn.run(app, host=os.getenv("EXECUTION_HOST", "127.0.0.1"), port=int(os.getenv("EXECUTION_PORT", "8787")),
            access_log=False, log_config=None)
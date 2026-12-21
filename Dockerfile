FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 EXECUTION_HOST=0.0.0.0
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
RUN groupadd --gid 10001 trader
RUN useradd --uid 10001 --gid trader --create-home trader
RUN mkdir /app/data
RUN chown trader:trader /app/data
COPY execution_service ./execution_service
COPY analysis ./analysis
COPY backtest ./backtest
USER trader
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/health', timeout=3)"]
CMD ["python", "-m", "execution_service"]
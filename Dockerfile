FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN groupadd --gid 10001 gocoach && useradd --uid 10001 --gid 10001 --create-home gocoach
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt
COPY --chown=gocoach:gocoach backend /app/backend
COPY --chown=gocoach:gocoach web /app/web
COPY --chown=gocoach:gocoach scripts/run.py /app/scripts/run.py
RUN mkdir -p /app/data && chown gocoach:gocoach /app/data
USER gocoach
EXPOSE 8000
CMD ["python", "scripts/run.py", "--host", "0.0.0.0", "--port", "8000"]

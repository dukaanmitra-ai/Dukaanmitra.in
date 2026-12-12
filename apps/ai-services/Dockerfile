FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN groupadd -r app && useradd -r -g app app \
    && mkdir -p uploads \
    && chown -R app:app /app/uploads
EXPOSE 8000
USER app
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]

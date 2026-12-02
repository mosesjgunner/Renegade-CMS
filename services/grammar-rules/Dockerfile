FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY rules.py server.py ./
ENV GRAMMAR_RULES_HOST=0.0.0.0 GRAMMAR_RULES_PORT=8077
EXPOSE 8077
CMD ["python", "server.py"]

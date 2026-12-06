FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 chromium chromium-sandbox xvfb ffmpeg pulseaudio pulseaudio-utils fonts-liberation ca-certificates && rm -rf /var/lib/apt/lists/* && useradd -m -u 10001 maxplay
WORKDIR /app
COPY server.py demo.html maxplay-catalog.json ./
USER maxplay
ENV BIND=0.0.0.0 PORT=8080
EXPOSE 8080
CMD ["python3","-u","server.py"]

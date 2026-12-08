# Nightly backup tooling (nuoikenh#72): pg_dump 16 (same image as the database), age, AWS CLI for
# the S3 API of Cloudflare R2 (or MinIO locally).
FROM pgvector/pgvector:0.8.7-pg16-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends age awscli ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY *.sh roles.sql lifecycle.json /opt/backup/
RUN chmod +x /opt/backup/*.sh && mkdir -p /state && chown postgres:postgres /state
ENV PATH=/opt/backup:$PATH
USER postgres
ENTRYPOINT []
CMD ["schedule.sh"]

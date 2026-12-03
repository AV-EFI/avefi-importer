# Pruefdienst auf Basis von avefi-validate.
#
# Der Dienst baut die Pruefung nicht nach: Er benutzt dasselbe Paket und
# denselben Validator wie `avefi-validate`. Die Node-Anwendung fragt ihn ueber
# HTTP und liest den Bericht nach Vertrag 1.1.
FROM python:3.14-slim
RUN apt-get update && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*

# Gepinnt ist der gepushte Commit der Fassung 0.7.0.
# Ueber die Bauargumente laesst sich auf einen Fork oder einen anderen Commit
# zeigen; der Vorgabewert bleibt der freigegebene Stand.
ARG AVEFI_SCHEMA_REPO=github.com/AV-EFI/av-efi-schema.git
ARG AVEFI_SCHEMA_REF=b638403d7637ba4b81d7f1e25c4ce1d3462b7253
RUN pip install --no-cache-dir fastapi "uvicorn[standard]" \
 && pip install --no-cache-dir \
      "avefi_schema[fast] @ git+https://${AVEFI_SCHEMA_REPO}@${AVEFI_SCHEMA_REF}"

# Schemapruefung und Vertrag muessen ohne Netz ladbar sein. Der Aufruf nennt
# zugleich Paketversion und Engine, damit ein Bau mit falschem Extra auffaellt.
RUN python -c "from avefi_validate import REPORT_CONTRACT_VERSION, get_schema_validator, schema_fingerprint; print(REPORT_CONTRACT_VERSION, schema_fingerprint()['package'], get_schema_validator().engine)"

WORKDIR /app
COPY service.py test_service.py /app/
EXPOSE 8000
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8000"]

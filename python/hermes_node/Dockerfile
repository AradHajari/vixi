# Linux node for tests (W9.1): python:3.12-slim + the hermes-node wheel + test deps.
#   docker build -f python/hermes_node/Dockerfile -t hermes-node-test python/hermes_node
#   docker run --rm hermes-node-test pytest -q                       # unit tests on Linux
#   (run real nodes with --init so orphaned grandchildren of killed commands are reaped)
#   docker run --init -it -v hn-home:/home/node/.hermes-node hermes-node-test hermes-node login --api …
ARG PY=3.12
FROM python:${PY}-slim
RUN useradd -m -u 1000 node && mkdir -p /workspace /home/node/.hermes-node && chown node /workspace /home/node/.hermes-node && chmod 700 /home/node/.hermes-node
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
COPY tests ./tests
RUN pip install --no-cache-dir '.[test]'
RUN chown -R node /src
USER node
ENV HERMES_NODE_HOME=/home/node/.hermes-node
CMD ["hermes-node", "--help"]

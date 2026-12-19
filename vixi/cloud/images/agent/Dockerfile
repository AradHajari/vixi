# syntax=docker/dockerfile:1.7
#
# The Vixi Cloud agent: upstream's own image, unmodified, plus the vixi-cloud plugin, Vixi's
# SOUL.md and a start-up step that points the gateway's webapp, sign-in and model provider at
# Vixi Cloud. Build the base from the repository root first:
#
#   docker build -t vixi/hermes-base:dev .
#   docker build -f vixi/cloud/images/agent/Dockerfile -t vixi/agent:dev .
#
# (vixi/cloud/deploy/compose.yaml does both with `docker compose --profile build build`.)
# The provisioner runs it with CMD `gateway run` and the env from src/provisioner/spec.ts.

ARG HERMES_BASE=vixi/hermes-base:dev
FROM ${HERMES_BASE}

LABEL org.opencontainers.image.title="Vixi agent" \
      org.opencontainers.image.vendor="Vixi AI" \
      org.opencontainers.image.description="A hosted Vixi agent: upstream gateway with the Vixi Cloud plugin"

USER root
# The whole plugin (every module, so a new one such as machines.py needs no edit here; its tests come along
# and are never imported).
COPY --chown=root:root vixi/plugins/vixi_cloud/ /opt/vixi/plugins/vixi-cloud/
# The owner's computer relay (vixi/relay) and the plugin as the `vixi.plugins.vixi_cloud` package, which its
# dashboard routes import (dashboard/relay_api.py: the relay WebSocket and the paired computers, machines.py).
# The base image's `COPY . .` has both too; these keep the agent image's copies in step with its plugins.
COPY --chown=root:root vixi/relay/ /opt/hermes/vixi/relay/
COPY --chown=root:root vixi/plugins/vixi_cloud/ /opt/hermes/vixi/plugins/vixi_cloud/
COPY --chown=root:root vixi/plugins/vixi_computer/__init__.py vixi/plugins/vixi_computer/plugin.yaml \
     /opt/vixi/plugins/vixi-computer/
COPY --chown=root:root vixi/cloud/images/agent/SOUL.md vixi/cloud/images/agent/configure.py \
     vixi/cloud/images/agent/policy.py vixi/cloud/images/agent/provenance.py /opt/vixi/
COPY --chown=root:root --chmod=0755 vixi/cloud/images/agent/03-vixi-cloud /etc/cont-init.d/03-vixi-cloud

# The provenance marker names this image and its release (upstream's base says nousresearch/hermes-agent, 0.0.0).
ARG VIXI_IMAGE=ghcr.io/aradhajari/vixi-agent
RUN VIXI_IMAGE="$VIXI_IMAGE" /opt/hermes/.venv/bin/python3 /opt/vixi/provenance.py

# Fail the build if the plugin does not import against this upstream version.
RUN cd /opt/hermes && /opt/hermes/.venv/bin/python3 -c \
      "import importlib.util as u, sys; s=u.spec_from_file_location('vixi_cloud', '/opt/vixi/plugins/vixi-cloud/__init__.py', submodule_search_locations=['/opt/vixi/plugins/vixi-cloud']); m=u.module_from_spec(s); sys.modules['vixi_cloud']=m; s.loader.exec_module(m); assert callable(m.register)" \
 && /opt/hermes/.venv/bin/python3 -c "import sys; sys.path.insert(0, '/opt/hermes'); import hermes_yaml" \
 && cd /opt/hermes && /opt/hermes/.venv/bin/python3 -c "import vixi.relay.hub, vixi.relay.computer, vixi.plugins.vixi_cloud.machines" \
 && /opt/hermes/.venv/bin/python3 -c "import importlib.util as u; s=u.spec_from_file_location('relay_api', '/opt/vixi/plugins/vixi-cloud/dashboard/relay_api.py'); m=u.module_from_spec(s); s.loader.exec_module(m); assert {r.path for r in m.router.routes} >= {'/relay', '/machines'}"

EXPOSE 9120
CMD ["gateway", "run"]

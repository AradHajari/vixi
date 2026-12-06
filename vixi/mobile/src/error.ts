// The agent page failed to load (no network, DNS, TLS…). Hand over to the bootstrap, which
// shows the offline screen and retries.
location.replace('/index.html?from=load-error')

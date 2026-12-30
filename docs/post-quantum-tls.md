# Post-quantum key exchange

Files are encrypted with AES-256, which no known quantum algorithm breaks. Connections are the weak spot: with X25519 key exchange, someone could record traffic now and read it if that curve is ever broken.

The hybrid X25519MLKEM768 fixes that. It needs OpenSSL 3.5, and Ubuntu 24.04 ships 3.0. So nginx runs in the official container image, which has it. The container reads the same `/etc/nginx` on the server, so every site there is included, also those that are not BitAtlas. LegacyShield is one of them.

Browsers and clients that don't know the hybrid keep using X25519.

## Switch over

On the server, as root:

```bash
cd /opt/bitatlas/infra/nginx
./edge.sh check     # tests the config, changes nothing
./edge.sh switch
```

Expect the sites to be unreachable for a few seconds. `switch` requests the front page of every site before and after. If a site that worked answers differently, it goes back to the old nginx by itself.

Then:

1. Run `certbot renew --dry-run`. `switch` points Certbot at `nginx-ctl`, so renewed certificates are loaded by the nginx that is running.
2. Upload and download a file on bitatlas.com.
3. Set the GitHub repository variable `REQUIRE_PQ_TLS` to `true`. From then on a deploy fails if a domain falls back to X25519. Until then it only warns.

To undo it: `./edge.sh rollback`, and remove the variable.

## Updates

Ubuntu no longer updates the nginx that serves the sites. Running `switch` again fetches the newest image and has the same safety check. If there is no new image, nothing restarts. To do that every Monday:

```bash
echo '0 5 * * 1 root /opt/bitatlas/infra/nginx/edge.sh switch >> /var/log/edge-nginx.log 2>&1' > /etc/cron.d/edge-nginx
```

After changing something in `/etc/nginx`, reload with `./nginx-ctl -t && ./nginx-ctl -s reload`. `systemctl reload nginx` no longer does anything.

Once the server runs Ubuntu 26.04, its own nginx can do this too. Run `./edge.sh rollback` after that upgrade.

## Log rotation

`switch` adds a line to `/etc/logrotate.d/nginx`, so nginx opens new log files after rotation. If it says it could not, add this to the `postrotate` part:

```
docker kill -s USR1 edge-nginx >/dev/null 2>&1 || true
```

## Keys in the hosted MCP server's logs

The hosted MCP server accepts the master key and wallet key in the URL as well as in headers. nginx writes URLs to its log. To see whether that has happened:

```bash
zgrep -lE 'bitatlas(Master|Wallet)Key=' /var/log/nginx/*
```

If it lists files, those logs contain keys. Delete them, and stop logging the query string. Put this in `/etc/nginx/conf.d/no-query.conf`:

```nginx
log_format no_query '$remote_addr - $remote_user [$time_local] "$request_method $uri $server_protocol" $status $body_bytes_sent "-" "$http_user_agent"';
```

and this in the `server` block for mcp.bitatlas.com:

```nginx
access_log /var/log/nginx/access.log no_query;
```

The error log can't leave out the query string, so this is not complete. The real fix is to stop accepting keys in the URL. `docker logs bitatlas-mcp-1 2>&1 | grep 'sent in the URL'` shows whether anyone did that since the last deploy. Once it stays empty for a while, remove the option from `mcp-server/http.js`.

## What this does not cover

- Traffic that was recorded before the switch.
- The hosted MCP server still receives the master key. Run the MCP server locally to avoid that.
- Connections through another service, such as Smithery, are only as strong as that service's own.
- Certificates still use elliptic curves. That matters only once someone can break them during a connection.
- x402 payments use the signatures of the Base blockchain.

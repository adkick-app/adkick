#!/usr/bin/env bash
# Podpis wersji dla Firefoksa (serwer Mozilli). Ponawiamy tylko przejściowe błędy: 25.12.2026 Mozilla odrzuciła znacznik czasu
# („JWT exp is too long” – rozjechane zegary) i Firefox został na poprzedniej wersji. Nieudany podpis nie zatrzymuje wydania dla Chrome.
if [ -z "$AMO_JWT_ISSUER" ]; then echo "Brak kluczy AMO – pomijam podpis Firefoksa"; exit 0; fi
for i in 1 2 3 4; do
  if node build/podpis/node_modules/web-ext/bin/web-ext.js sign --channel unlisted -s dist/firefox -a ff-signed \
    --api-key "$AMO_JWT_ISSUER" --api-secret "$AMO_JWT_SECRET" --approval-timeout 900000 2>&1 | tee podpis.log; [ "${PIPESTATUS[0]}" = 0 ]; then ls ff-signed; exit 0; fi
  grep -qiE 'JWT|50[0-9]|ECONN|ETIMEDOUT|fetch failed|throttled' podpis.log || break
  [ "$i" = 4 ] || { echo "Próba $i nieudana (błąd przejściowy) – ponawiam za $((i * 40)) s"; sleep $((i * 40)); }
done
echo "::warning::Podpis Firefoksa nieudany"
exit 0

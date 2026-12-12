# Check a DIF Universal Resolver driver

The [DIF Universal Resolver](https://github.com/decentralized-identity/universal-resolver) can route `did:bsv` to a resolver you operate. The following check runs against a local driver. It establishes no routing on a public DIF service.

## Run the integration check

Use Node.js 22 or later and a local Docker Desktop engine where `host.docker.internal` can reach the host's loopback address. From the repository root, install the locked dependencies and fetch the exact image once.

```sh
npm ci
docker pull universalresolver/uni-resolver-web@sha256:ac9b083a39bc51e3d639a4b0a7d5c9868b32aa6cfb22c074cc3f516a0fb62fdb
npm run check:dif
```

The check starts a resolver backed by the [public vectors](../vectors/README.md) and a temporary DIF container. Both listeners bind to host loopback on available ports. No wallet, API key or blockchain lookup is needed. The check removes its container on exit. A non-zero exit signals a failed check or unavailable local service.

If the Docker engine cannot reach a loopback listener on its host, run the check against an existing local DIF instance configured as below. Supply its base URL. This form starts no container. Its driver must resolve the reference mainnet examples.

```sh
npm run check:dif -- http://127.0.0.1:8080
```

## Configure the driver

Replace the `did:bsv` entry in the [driver list](https://github.com/decentralized-identity/universal-resolver/blob/ef18710031516e916fce5c2c507f4496c0e107fd/uni-resolver-web/src/main/resources/application.yml#L417-L421) with the following settings. Use the base URL of a compatible resolver reachable from the DIF process. Keep other drivers in the list if you serve other methods.

```yaml
uniresolver:
  drivers:
    - pattern: "^(did:bsv:.+)$"
      url: "https://resolver.example.org/"
      supportsOptions: true
      httpHeaders:
        X-DID-BSV-Profile: dif
```

Setting only `uniresolver_web_driver_url_bsv` changes the destination. The pinned driver also needs `supportsOptions` to forward `versionId` and the profile header to preserve deactivation. Check that a historical result carries the requested version before relying on it.

Ask DIF for `application/did-resolution` and percent-encode the DID, including both colons. Leave the query separator outside the encoded identifier. The pinned service handles a query on a plain DID as dereferencing, which can return HTTP 406.

```sh
curl -i -H 'Accept: application/did-resolution' \
  'http://127.0.0.1:8080/1.0/identifiers/did%3Absv%3A665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2?versionId=ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019'
```

## Interpret the result

| Request through the configured driver | Expected HTTP status |
|---|---|
| Self-controlled, updated or earlier active document | 200 with the requested document and evidence |
| Deactivated DID, current or historical | 410 with the requested document and `deactivated: true` |
| Issuance transaction used as a document version | 404 with `NOT_FOUND` |
| Unsupported `versionTime` | 501 with `FEATURE_NOT_SUPPORTED` |

The profile applies only when the driver requests `application/did-resolution` and sends `X-DID-BSV-Profile: dif`. The pinned DIF release discards a result with a null document and no error. The profile therefore carries the document on 410 and omits the error field. It also supplies `_http_code` on errors to preserve their HTTP status through the driver. Never accept a deactivated document for current authentication. See the [HTTP contract](../spec/did-bsv.md#7-resolver-http-interface) for direct requests to the resolver.

# The hosted resolver, and hosting your own

The BSV Association runs a public `did:bsv` resolver so that anyone can resolve an identifier without running infrastructure first. It is one instance of the reference resolver in this repository, and nothing about the method depends on it: the specification names no hostname, and any resolver that implements section 7 is interchangeable with it by changing a base URL.

## The BSVA instance

```
https://did.bsvb.net
```

The hostname is provisional. Check the root page for its running version. It resolves against mainnet and takes its transactions, block headers and spend state from WhatsOnChain, which is the dependency the specification's section 6 asks an operator to state. The service has no availability commitment. To manage your own hosting and availability, follow the self-hosting instructions below.

Check it:

```sh
curl https://did.bsvb.net/health
curl https://did.bsvb.net/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
curl -o /dev/null -w '%{http_code}\n' https://did.bsvb.net/1.0/identifiers/did:bsv:7a3d5be4f0cbafa185de4f3f9169d9e5658ddc68e463a29426839788c1d073be
```

The first returns the chain height; the second returns the reference identifier that has been updated once, with status 200; the third returns 410, since that identifier has been deactivated.

## Pointing a consumer at a resolver

A consumer names its resolver as a base URL and appends the paths of specification section 7. Pointing it at a different resolver is a configuration change; nothing on chain changes. Before switching, compare both services using the [compatibility guide](compatibility.md). If you use a DIF Universal Resolver, follow the [driver configuration and integration check](dif.md). The driver needs explicit option forwarding to select historical versions correctly.

On the default interface, a current deactivation returns 410 with the last document. An earlier version of a deactivated identifier returns 200 and `deactivated: true`. In both cases reject the key for new authentication. A 503 means the resolver could not establish a result. Do not substitute a cached active response.

## Hosting your own

The resolver is a single stateless Node process with no database, so it runs anywhere that can run a container or Node 22. [`self-hosting.md`](self-hosting.md) covers the process, its environment variables and what it depends on. For a hosted deployment on any platform:

1. Build the image from the repository's `Dockerfile`, or let the platform build it; the image listens on `PORT`, which most platforms inject.
2. Provide `WOC_API_KEY` through your deployment secret store. Anonymous requests are rate limited and can time out even at low traffic volumes.
3. Give it a hostname and a certificate at your platform or reverse proxy. Nothing in the service depends on the name.
4. Use `/health` as the platform's health check: it answers 200 with the chain height when the chain source is reachable and 503 when it is not.
5. Verify from outside with the three commands above against your own hostname.

Record the exact revision, package version and image digest for each deployment. Verify the endpoints after deployment and retain a known working image for rollback. If you run a public instance, add it to the README's list of public resolvers by pull request.

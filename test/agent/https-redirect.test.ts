import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { httpsRedirect } from "../../src/web/https-redirect.ts";

const SITE = "https://payme.deplace.space";
// Cloudflare tells the origin which scheme the visitor used in CF-Visitor.
const visitor = (scheme: string) => new Headers({ "cf-visitor": JSON.stringify({ scheme }) });

describe("sending plain-HTTP visitors to HTTPS", () => {
  it("a visitor who came over http goes to the same page over https", () => {
    assert.equal(
      httpsRedirect("http://localhost:3000/verify/0xab?tab=record", visitor("http"), SITE),
      "https://payme.deplace.space/verify/0xab?tab=record",
    );
  });

  it("a visitor already on https stays put", () => {
    assert.equal(httpsRedirect("http://localhost:3000/login", visitor("https"), SITE), null);
  });

  it("requests that didn't come through Cloudflare (the scheduler, release checks) are left alone", () => {
    assert.equal(httpsRedirect("http://localhost:3000/", new Headers(), SITE), null);
  });

  it("a header it can't read is left alone rather than guessed at", () => {
    assert.equal(httpsRedirect("http://localhost:3000/", new Headers({ "cf-visitor": "not json" }), SITE), null);
  });

  it("always sends visitors to Payme's own address, whatever host the request names", () => {
    const headers = visitor("http");
    headers.set("host", "evil.example");
    assert.equal(httpsRedirect("http://evil.example/login", headers, SITE), "https://payme.deplace.space/login");
  });
});

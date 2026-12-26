// Direct RPC probe of the new contract's reads
const RPC = "https://soroban-testnet.stellar.org";
const CONTRACT = "CBVVTYYDMKQIRL64MXZ4NK5KMP57PKF72HKWYNXNR2OYYHY3ZYDIMXNL";
async function call(fn, args = []) {
  const xdr = await fetch(RPC, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: {
      transaction: "AAAAAAAAAA==" // placeholder replaced below
    }})
  }).then(r => r.json());
  return xdr;
}
console.log("placeholder probe skipped; using SDK instead");

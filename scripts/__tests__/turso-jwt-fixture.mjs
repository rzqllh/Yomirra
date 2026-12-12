/** @param {object} claims @param {object} header */
export function fixtureTursoJwt(claims={a:"ro"},header={alg:"EdDSA",typ:"JWT"}){
  const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode(header)}.${encode(claims)}.${Buffer.alloc(64).toString("base64url")}`;
}

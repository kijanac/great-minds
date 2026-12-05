import { Option } from "effect";
import type { HttpServerRequest } from "effect/http";
import ipaddr from "ipaddr.js";

const throttleAddress = (raw: string) => {
  const candidate = raw.trim();
  if (!ipaddr.isValid(candidate)) return null;
  const address = ipaddr.process(candidate);
  if (address.kind() === "ipv4") return address.toString();
  return `${address.toNormalizedString().split(":").slice(0, 4).join(":")}::/64`;
};

export const clientAddress = (
  request: HttpServerRequest.HttpServerRequest,
  header: Option.Option<string>,
) => {
  const forwarded = Option.flatMap(header, (name) => Option.fromNullishOr(request.headers[name]));
  const raw = Option.orElse(forwarded, () => request.remoteAddress);
  return Option.match(raw, { onNone: () => null, onSome: throttleAddress });
};

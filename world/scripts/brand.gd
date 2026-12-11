class_name WorldBrand
extends RefCounted
## The visible name. Set once at boot from --brand= (desktop) or ?brand= (the console's
## iframe passes the server's ALBERT_BRAND_NAME). The agent id stays "albert": events and
## looks are keyed by it.

static var name: String = "Albert"
static var acronym: String = "A.L.B.E.R.T."


## Same rule as harness/runtime/_brand.mjs acronymOf: one short word becomes dotted capitals,
## anything longer stays as written, in capitals.
static func apply(n: String) -> void:
	var clean := n.strip_edges().left(24)
	if clean == "" or clean.to_lower() == "albert":
		return
	name = clean
	var letters := ""
	for ch in clean:
		if ch != " " and ch != "." and ch != "-" and ch != "'" and ch != "&":
			letters += ch
	if clean.contains(" ") or letters.length() > 8 or letters == "":
		acronym = clean.to_upper()
	else:
		acronym = ".".join(letters.to_upper().split("")) + "."


static func title(suffix: String) -> String:
	return name.to_upper() + " WORLD" + ("" if suffix == "" else "  :  " + suffix)

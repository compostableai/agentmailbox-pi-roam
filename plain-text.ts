// Each of these takes what comes next, whatever it is, so every character is read once: also those of hostile HTML.
const PIECE = /([^<]+|<(?![a-z/!?]))|<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?[a-z][^ \t\n\f\r/>]*)|<[/!?][^>]*>?/iy;
const ATTRIBUTE =
	/[ \t\n\f\r/]*(?:(>)|(=?[^ \t\n\f\r/>=]*)[ \t\n\f\r]*(?:=[ \t\n\f\r]*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^ \t\n\f\r>]*)))?)/y;
const UNSHOWN = new Map(
	["script", "style", "title"].map((tag) => [tag, new RegExp(`[\\s\\S]*?(?=</${tag}[ \\t\\n\\f\\r/>]|$)`, "iy")]),
);

/** What an email's HTML says, as text. Nothing in it is drawn or loaded, so a link shows where it leads. */
export function plainText(html: string): string {
	const said: string[] = [];
	let link: { readonly address: string; readonly from: number } | undefined;
	let at = 0;

	const next = (pattern: RegExp): readonly (string | undefined)[] => {
		pattern.lastIndex = at;
		const found = pattern.exec(html) ?? [];
		at = pattern.lastIndex;
		return found;
	};
	const readTag = () => {
		let href: string | undefined;
		while (at < html.length) {
			const [, end, name, ...value] = next(ATTRIBUTE);
			if (end !== undefined) break;
			if (name?.toLowerCase() === "href") href ??= value.find((each) => each !== undefined);
		}
		return href;
	};
	const endLink = () => {
		if (link === undefined) return;
		const { address, from } = link;
		const words = said.slice(from).join("").trim();
		if (!/^(?:#|$)/.test(address) && address !== words && address !== `mailto:${words}`) said.push(` (${address})`);
		link = undefined;
	};

	while (at < html.length) {
		const [, words, tag] = next(PIECE);
		if (words !== undefined) said.push(decoded(words).replace(/\s+/g, " "));
		if (tag === undefined) continue;
		const name = tag.toLowerCase();
		const href = readTag();
		if (name === "a" || name === "/a") endLink();
		if (name === "a" && href !== undefined)
			link = {
				address: decoded(href)
					.replace(/[\t\n\r]/g, "")
					.trim(),
				from: said.length,
			};
		said.push(breakAt(name));
		const unshown = UNSHOWN.get(name);
		if (unshown !== undefined) next(unshown);
	}
	endLink();
	return said
		.join("")
		.replace(/ +/g, " ")
		.replace(/ ?\n ?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function breakAt(tag: string): string {
	if (tag === "li") return "\n- ";
	if (/^\/t[dh]$/.test(tag)) return " ";
	if (/^(?:br|hr|\/tr|\/dt|\/dd)$/.test(tag)) return "\n";
	return /^\/?(?:p|div|h[1-6]|ul|ol|table|blockquote|section|article|header|footer)$/.test(tag) ? "\n\n" : "";
}

/** HTML's names for the characters from U+00A0 to U+00FF, in their order. */
const LATIN =
	"nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";

/** The names that emails use. Any other of HTML's two thousand stays as it was written. */
const NAMED = new Map([
	...LATIN.split(" ").map((name, index): [string, string] => [name, String.fromCodePoint(0xa0 + index)]),
	...Object.entries({
		AMP: "&",
		amp: "&",
		apos: "'",
		bdquo: "„",
		bull: "•",
		check: "✓",
		COPY: "©",
		Dagger: "‡",
		dagger: "†",
		emsp: " ",
		ensp: " ",
		euro: "€",
		GT: ">",
		gt: ">",
		hearts: "♥",
		hellip: "…",
		larr: "←",
		ldquo: "“",
		lsaquo: "‹",
		lsquo: "‘",
		LT: "<",
		lt: "<",
		mdash: "\u2014",
		minus: "−",
		ndash: "\u2013",
		OElig: "Œ",
		oelig: "œ",
		permil: "‰",
		QUOT: '"',
		quot: '"',
		rarr: "→",
		rdquo: "”",
		REG: "®",
		rsaquo: "›",
		rsquo: "’",
		sbquo: "‚",
		Scaron: "Š",
		scaron: "š",
		thinsp: " ",
		trade: "™",
		Yuml: "Ÿ",
		zwj: "\u200d",
		zwnj: "",
	}),
]);

function decoded(text: string): string {
	return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,7});/gi, (all: string, name: string) => {
		if (!name.startsWith("#")) return NAMED.get(name) ?? all;
		const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
	});
}

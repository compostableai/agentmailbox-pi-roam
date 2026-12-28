// The two keys of a mailbox. What is typed goes to Roam's secret store and nowhere else.

import { Button, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { ErrorLine, InputRow, RowList, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Keys } from "./contract.ts";
import { messages } from "./messages.ts";

export function KeysForm({
	connect,
	onDone,
}: {
	readonly connect: (keys: Keys, ctx: Context) => Promise<unknown>;
	readonly onDone?: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [clientId, setClientId] = useState("");
	const [clientSecret, setClientSecret] = useState("");
	const keys = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
	const isReady = keys.clientId !== "" && keys.clientSecret !== "";
	const submit = async () => {
		if (!isReady) return;
		const { kind } = await action.run((ctx) => connect(keys, ctx));
		if (kind === "done") onDone?.();
	};
	return (
		<Stack align="stretch" gap="medium">
			<RowList>
				<InputRow label={t("clientId")} onChange={setClientId} onSubmit={() => void submit()} value={clientId} />
				<InputRow
					label={t("clientSecret")}
					onChange={setClientSecret}
					onSubmit={() => void submit()}
					secret
					value={clientSecret}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<Stack direction="row">
				<Button disabled={!isReady} onClick={() => void submit()} pending={action.pending}>
					{t("connect")}
				</Button>
			</Stack>
		</Stack>
	);
}

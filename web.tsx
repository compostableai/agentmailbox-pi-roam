import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { InboxIcon, requestForm, thingPage } from "@earendil-works/pi-roam/v1/web";
import { MailboxKind, MailboxView, SendApproval } from "./contract.ts";
import { MailboxSettings, MailboxStatus, SETTINGS_READ, STATUS_READ } from "./mailbox-settings.tsx";
import { EmailRoute, MAILBOX_READ, MailboxScreen } from "./mailbox-view.tsx";
import { messages } from "./messages.ts";
import { SendForm } from "./send-form.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, MailboxKind, {
		title: messages.message("kindTitle"),
		icon: InboxIcon,
		views: [
			{
				id: MailboxView,
				title: messages.message("viewTitle"),
				area: "main",
				component: MailboxScreen,
				route: EmailRoute,
				read: MAILBOX_READ,
			},
		],
		settings: { component: MailboxSettings, read: SETTINGS_READ },
		status: { component: MailboxStatus, read: STATUS_READ },
		// Its emails are its place's people's to read. Nobody else is let in on it alone.
		face: { share: false },
	});
	requestForm(self, SendApproval, SendForm, {
		title: messages.message("approvalTitle"),
		icon: InboxIcon,
		keepDraft: true,
	});
});

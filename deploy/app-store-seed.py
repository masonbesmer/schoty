#!/usr/bin/env python3
"""Seeds the fictional demo workspace for the App Store screenshots (V10-5) through the
public API of a fresh, disposable server: the fixture account (the one the iOS UI tests sign
in with) completes setup, invites a second person, and both create projects, issues, a board,
comments and an agent run that waits for approval. Every name is invented.
Usage: deploy/app-store-seed.py http://localhost:18085 <setup token>"""
import datetime
import http.cookiejar
import json
import secrets
import sys
import urllib.error
import urllib.request
import uuid

base = sys.argv[1]
today = datetime.date.today()


def day(offset):
    return (today + datetime.timedelta(days=offset)).isoformat()


class Session:
    def __init__(self, bearer=None):
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.bearer = bearer

    def call(self, method, path, body=None, expect=(200, 201, 202, 204), **headers):
        headers = {"Origin": base, "Content-Type": "application/json", **headers}
        if self.bearer:
            headers["Authorization"] = f"Bearer {self.bearer}"
        request = urllib.request.Request(f"{base}/api/v2/{path}", method=method, headers=headers,
                                         data=None if body is None else json.dumps(body).encode())
        try:
            with self.opener.open(request) as response:
                data = response.read()
        except urllib.error.HTTPError as error:
            sys.exit(f"{method} {path}: {error.code} {error.read().decode()[:500]}")
        return json.loads(data) if data else {}


def text(value, *marks):
    node = {"type": "text", "text": value}
    if marks:
        node["marks"] = [{"type": m} for m in marks]
    return node


def para(*content):
    return {"type": "paragraph", "content": list(content)}


def doc(*content):
    return {"type": "doc", "schemaVersion": 1, "content": list(content)}


me = Session()
me.call("POST", "setup", {"setupToken": sys.argv[2], "email": "simulator@example.test", "displayName": "Jordan Lee",
                          "password": "simulator fixture password"})
my_id = me.call("GET", "me")["id"]
workspace_row = me.call("GET", "workspaces")["items"][0]
workspace = workspace_row["id"]
me.call("PATCH", f"workspaces/{workspace}", {"name": "Northwind Labs"}, **{"If-Match": f'"{workspace_row["version"]}"'})
team = me.call("GET", f"workspaces/{workspace}/teams")["items"][0]["id"]

projects = {}
for key, name in [("MOB", "Mobile App"), ("WEB", "Web Platform")]:
    projects[key] = me.call("POST", f"workspaces/{workspace}/projects",
                            {"owningTeamId": team, "slug": name.lower().replace(" ", "-"), "key": key, "name": name})

# A second (invented) person, so the inbox has mentions and assignments from someone else.
invite = me.call("POST", f"workspaces/{workspace}/invites", {"email": "sam.ortega@example.test", "role": "member"})
sam = Session()
sam.call("POST", f"workspaces/{workspace}/invites/redeem", {"token": invite["token"], "displayName": "Sam Ortega",
                                                "password": secrets.token_hex(16)})
sam_id = sam.call("GET", "me")["id"]
for project in projects.values():
    current = me.call("GET", f"workspaces/{workspace}/projects/{project['id']}")
    me.call("POST", f"workspaces/{workspace}/projects/{project['id']}/grants", {"userId": sam_id, "role": "contributor"},
            **{"If-Match": f'"{current["version"]}"'})

labels = {name: me.call("POST", f"workspaces/{workspace}/labels", {"name": name})["id"] for name in ["ios", "design", "performance"]}

ORDER = ["backlog", "todo", "active", "done"]


def issue(who, key, title, status="backlog", priority="none", due=None, assignees=(), label_names=(), description=None):
    body = {"projectId": projects[key]["id"], "title": title, "priority": priority, "assigneeIds": list(assignees),
            "labelIds": [labels[n] for n in label_names]}
    if due is not None:
        body["dueDate"] = day(due)
    created = who.call("POST", f"workspaces/{workspace}/issues", body, **{"Idempotency-Key": str(uuid.uuid4())})
    if description:
        created = who.call("PATCH", f"workspaces/{workspace}/issues/{created['id']}", {"description": description},
                           **{"If-Match": f'"{created["version"]}"'})
    while ORDER.index(created["status"]) < ORDER.index(status):
        step = ORDER[ORDER.index(created["status"]) + 1]
        move = next(t for t in who.call("GET", f"workspaces/{workspace}/issues/{created['id']}/transitions")["items"] if t["to"] == step)
        created = who.call("POST", f"workspaces/{workspace}/issues/{created['id']}/transition", {"transitionId": move["id"]},
                           **{"If-Match": f'"{created["version"]}"', "Idempotency-Key": str(uuid.uuid4())})
    return created


offline = doc(
    {"type": "heading", "attrs": {"level": 2}, "content": [text("Goal")]},
    para(text("Keep the issue list and drafts usable on a train or plane. Changes made offline are "),
         text("queued", "bold"), text(" and sent when the connection returns.")),
    {"type": "heading", "attrs": {"level": 2}, "content": [text("Scope")]},
    {"type": "bulletList", "content": [
        {"type": "listItem", "content": [para(text("Cache the last 200 issues of each pinned board"))]},
        {"type": "listItem", "content": [para(text("Show an "), text("Offline", "italic"), text(" banner with the last sync time"))]},
        {"type": "listItem", "content": [para(text("Resolve conflicts with the server's "), text("version", "code"), text(" check"))]},
    ]},
    {"type": "heading", "attrs": {"level": 2}, "content": [text("Checklist")]},
    {"type": "taskList", "content": [
        {"type": "taskItem", "attrs": {"checked": True}, "content": [para(text("Agree on the cache size with design"))]},
        {"type": "taskItem", "attrs": {"checked": True}, "content": [para(text("Prototype the sync queue"))]},
        {"type": "taskItem", "attrs": {"checked": False}, "content": [para(text("Test on a slow network profile"))]},
    ]},
)

me_ = [my_id]
issue(me, "MOB", "Onboarding screens for new workspaces", "done", "medium", -6, me_, ["design"])
detail = issue(me, "MOB", "Offline mode for the issue list", "active", "high", 3, me_, ["ios", "performance"], offline)
issue(me, "MOB", "Haptic feedback when a card is moved", "active", "low", 9, me_, ["ios"])
issue(me, "MOB", "Dark mode contrast on board columns", "todo", "medium", 5, me_, ["design"])
issue(me, "MOB", "Crash when rotating during image upload", "todo", "urgent", 1, me_, ["ios"])
issue(me, "MOB", "Widget shows stale due dates after midnight", "backlog", "high", 12, me_, ["ios"])
issue(sam, "MOB", "Faster cold start on older devices", "backlog", "medium", None, [sam_id], ["performance"])
issue(sam, "MOB", "Accessibility labels for board filters", "todo", "medium", 7, [sam_id], ["ios"])
issue(me, "MOB", "Release notes for 2.4", "done", "low", -2, me_)
issue(me, "WEB", "Saved views load slowly with 5,000 issues", "active", "high", 4, me_, ["performance"])
issue(me, "WEB", "Export a board as CSV", "todo", "low", 15, me_)

# Someone else's activity on Jordan's issues: a mention, a comment and an assignment.
def comment(who, target, *content):
    version = who.call("GET", f"workspaces/{workspace}/issues/{target['id']}")["version"]
    who.call("POST", f"workspaces/{workspace}/issues/{target['id']}/comments", {"body": doc(para(*content))},
             **{"If-Match": f'"{version}"', "Idempotency-Key": str(uuid.uuid4())})


mention = {"type": "mention", "attrs": {"id": my_id, "label": "Jordan Lee"}}
comment(sam, detail, text("Hi "), mention,
        text(", the sync queue prototype works on the subway test route. Can we cap retries at five?"))
comment(me, detail, text("Five sounds right. I will add a backoff and a visible retry button."))
handoff = issue(sam, "WEB", "Rate limit the public board endpoint", "todo", "high", 6, [sam_id])
sam.call("PATCH", f"workspaces/{workspace}/issues/{handoff['id']}", {"assigneeIds": me_}, **{"If-Match": f'"{handoff["version"]}"'})
comment(sam, handoff, text("Handing this one over while I am out next week, "), mention, text("."))

# Columns per status of the task type: the board screen.
statuses = next(t for t in me.call("GET", f"workspaces/{workspace}/projects/{projects['MOB']['id']}/issue-types")["items"]
                if t["type"]["key"] == "task")["statuses"]
view = me.call("POST", f"workspaces/{workspace}/views", {"name": "Mobile sprint", "scope": "personal",
                                             "query": {"filter": {"kind": "project", "id": projects["MOB"]["id"]}}},
               **{"Idempotency-Key": str(uuid.uuid4())})
me.call("PUT", f"workspaces/{workspace}/views/{view['id']}/columns", {"columns": [
    {"name": s["name"], "mappings": [{"projectId": projects["MOB"]["id"], "type": "task", "status": s["id"], "default": False}]}
    for s in statuses if s["id"] in ORDER]}, **{"If-Match": f'"{view["version"]}"'})

# An agent whose runs wait for a person to approve the start: the approvals screen.
identity = me.call("POST", f"workspaces/{workspace}/service-identities", {"name": "Build agent"})
project = me.call("GET", f"workspaces/{workspace}/projects/{projects['MOB']['id']}")
me.call("POST", f"workspaces/{workspace}/projects/{project['id']}/grants", {"userId": identity["id"], "role": "contributor"},
        **{"If-Match": f'"{project["version"]}"'})
profile = me.call("POST", f"workspaces/{workspace}/agent-profiles", {"serviceIdentityId": identity["id"], "displayName": "Code assistant",
                                                         "avatarColor": "#336699", "capabilities": ["coding"]})
stage = {"id": "implement", "name": "Implement", "capability": "coding", "needs": [], "timeoutSeconds": 1800, "approval": False,
         "retries": 0, "inputs": [], "outputs": [{"name": "pr", "type": "pull_request"}]}
pipeline = me.call("POST", f"workspaces/{workspace}/projects/{project['id']}/pipelines",
                   {"name": "Fix and open a pull request", "draft": {"schemaVersion": 1, "stages": [stage]}})
me.call("POST", f"workspaces/{workspace}/projects/{project['id']}/pipelines/{pipeline['id']}/publish",
        **{"If-Match": f'"{pipeline["version"]}"'})
for title in ["Crash when rotating during image upload", "Widget shows stale due dates after midnight"]:
    target = next(i for i in me.call("POST", f"workspaces/{workspace}/issues/query?limit=100",
                                     {"filter": {"kind": "project", "id": project["id"]}})["items"] if i["title"] == title)
    me.call("POST", f"workspaces/{workspace}/issues/{target['id']}/agent-runs", {"pipelineId": pipeline["id"], "agentProfileId": profile["id"]})

print(detail["key"])

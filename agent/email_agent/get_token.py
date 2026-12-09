import json, time, webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlencode, urlparse, parse_qs
import httpx

secrets = json.loads(open("credentials.json").read())["installed"]
REDIRECT = "http://localhost:8080"
SCOPE = "https://www.googleapis.com/auth/gmail.readonly"

auth_url = secrets["auth_uri"] + "?" + urlencode({
    "client_id": secrets["client_id"], "redirect_uri": REDIRECT,
    "response_type": "code", "scope": SCOPE,
    "access_type": "offline", "prompt": "consent",
})
print("\nOpen this URL in your browser:\n")
print(auth_url)
print("\nWaiting for callback on port 8080...")

code_holder = {}

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        code_holder["code"] = parse_qs(urlparse(self.path).query).get("code", [None])[0]
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"<h2>Authentication successful! You can close this tab.</h2>")
    def log_message(self, *a): pass

HTTPServer(("localhost", 8080), H).handle_request()

if not code_holder.get("code"):
    print("No code received.")
    exit(1)

print("Code received, exchanging for token...")
resp = httpx.post(secrets["token_uri"], data={
    "client_id": secrets["client_id"],
    "client_secret": secrets["client_secret"],
    "code": code_holder["code"],
    "redirect_uri": REDIRECT,
    "grant_type": "authorization_code",
})
token = resp.json()
token["expires_at"] = time.time() + int(token.get("expires_in", 3600))
open("token.json", "w").write(json.dumps(token, indent=2))
print("Token saved to token.json!")

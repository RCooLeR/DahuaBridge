package httpserver

import (
	"encoding/json"
	"os/exec"
	"strings"
	"testing"

	"RCooLeR/DahuaBridge/internal/streams"
)

func TestVTOIntercomPageJavaScriptSyntax(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for embedded intercom JavaScript tests")
	}
	command := exec.CommandContext(t.Context(), node, "--check")
	command.Stdin = strings.NewReader(vtoIntercomPageScript(t))
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("intercom page script syntax: %v\n%s", err, output)
	}
}

func TestVTOIntercomPagePermissionTimeoutReleasesMicrophone(t *testing.T) {
	runVTOIntercomPageTest(t, `
  const pending = vm.runInContext('toggleMicrophone()', context);
  await settle();
  assert.equal(element('mic-button').disabled, true);
  const deadline = [...timers.values()].find(timer => timer.delay === 30000);
  assert.ok(deadline, 'microphone permission must have a deadline');
  deadline.callback();
  await pending;
  assert.equal(element('mic-button').disabled, false, 'permission timeout must unlock the button');
  assert.equal(vm.runInContext('micEnabled', context), false);
  assert.equal(peers.at(-1).closed, true, 'timed-out connection must close');
  assert.match(element('action-toast').textContent, /cancelled or timed out/);
  grantMicrophone(microphone);
  await settle();
  assert.equal(stoppedTracks, 1, 'a microphone granted after timeout must stop immediately');
  assert.equal(vm.runInContext('micStream', context), null);
`)
}

func TestVTOIntercomPageResetSupersedesPendingMicrophone(t *testing.T) {
	runVTOIntercomPageTest(t, `
  const pending = vm.runInContext('toggleMicrophone()', context);
  await settle();
  const pendingPeer = peers.at(-1);
  assert.equal(element('mic-button').disabled, true);
  await vm.runInContext('resetBridgeSession()', context);
  await pending;
  grantMicrophone(microphone);
  await settle();
  assert.equal(pendingPeer.closed, true);
  assert.notEqual(peers.at(-1), pendingPeer, 'reset must replace the pending peer');
  assert.deepEqual(peers.at(-1).directions, ['recvonly', 'recvonly']);
  assert.equal(vm.runInContext('micEnabled', context), false, 'obsolete toggle must not arm the receive-only peer');
  assert.equal(vm.runInContext('micStream', context), null);
  assert.equal(element('mic-button').disabled, false);
  assert.equal(element('mic-button').textContent, 'Enable Microphone');
  assert.equal(stoppedTracks, 1, 'obsolete permission grant must not remain capturing');
`)
}

func vtoIntercomPageScript(t *testing.T) string {
	t.Helper()
	page := renderVTOIntercomPage(streams.Entry{ID: "front", Name: "Front VTO"}, "stable", streams.Profile{}, nil)
	start := strings.LastIndex(page, "<script>")
	if start < 0 {
		t.Fatal("intercom page script missing")
	}
	script, _, found := strings.Cut(page[start+len("<script>"):], "</script>")
	if !found {
		t.Fatal("intercom page script is not closed")
	}
	return script
}

func runVTOIntercomPageTest(t *testing.T, assertions string) {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for embedded intercom JavaScript tests")
	}
	pageScript, err := json.Marshal(vtoIntercomPageScript(t))
	if err != nil {
		t.Fatal(err)
	}
	script := `const assert = require('node:assert/strict');
const vm = require('node:vm');
const elements = new Map();
function element(id) {
  if (!elements.has(id)) elements.set(id, {
    disabled: false, textContent: id === 'mic-button' ? 'Enable Microphone' : '',
    className: '', addEventListener() {}, play: async () => {},
  });
  return elements.get(id);
}
const timers = new Map();
let nextTimer = 0;
const peers = [];
let grantMicrophone;
let stoppedTracks = 0;
const track = { stop() { stoppedTracks++; } };
const microphone = { getTracks: () => [track], getAudioTracks: () => [track] };
class Peer {
  constructor() {
    this.iceGatheringState = 'complete';
    this.connectionState = 'new';
    this.directions = [];
    this.closed = false;
    peers.push(this);
  }
  addTransceiver(_track, options) {
    this.directions.push(options.direction);
    return { setCodecPreferences() {} };
  }
  async createOffer() { return { type: 'offer', sdp: 'synthetic offer' }; }
  async setLocalDescription(description) { this.localDescription = description; }
  async setRemoteDescription() {
    this.connectionState = 'connected';
    if (this.onconnectionstatechange) this.onconnectionstatechange();
  }
  close() { this.closed = true; }
}
const context = vm.createContext({
  console, AbortController,
  bridgePreparePage() {},
  bridgeFetch: async target => ({ ok: true, json: async () => target.endsWith('/offer')
    ? { type: 'answer', sdp: 'synthetic answer' } : { states: {} } }),
  document: { getElementById: element, querySelectorAll: () => [], addEventListener() {} },
  window: { addEventListener() {} },
  navigator: { mediaDevices: { getUserMedia: () => new Promise(resolve => { grantMicrophone = resolve; }) } },
  RTCPeerConnection: Peer,
  RTCRtpSender: { getCapabilities: () => ({ codecs: [{ mimeType: 'audio/PCMA', clockRate: 8000 }] }) },
  MediaStream: class { addTrack() {} },
  setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
  clearTimeout(id) { timers.delete(id); },
  setInterval() {},
});
const settle = () => new Promise(setImmediate);
vm.runInContext(` + string(pageScript) + `, context);
(async () => {
  await settle();
` + assertions + `
  console.log('intercom assertions passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
`
	command := exec.CommandContext(t.Context(), node, "-e", script)
	output, err := command.CombinedOutput()
	if err != nil || !strings.Contains(string(output), "intercom assertions passed") {
		t.Fatalf("intercom page behavior: %v\n%s", err, output)
	}
}

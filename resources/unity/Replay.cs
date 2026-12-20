// Installed only in the disposable runner, never in play/ or in the author's project.
#if UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Globalization;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.TestTools;
#if GE_UGUI
using UnityEngine.EventSystems;
using UnityEngine.UI;
#endif

namespace GameEvolve
{
    public sealed class Replay
    {
        [Serializable] class Request {
            public SceneSpec[] scenes;
            public string[] signalNames;
            public string blocked;
            public bool interactive;
        }
        [Serializable] class Next { public bool stop; public Step step; }
        [Serializable] class SceneSpec {
            public string path, state, seed;
            public bool muted, reduced_motion;
            public int width, height;
            public Step[] steps;
        }
        [Serializable] class Step {
            public string click, key, wait_for;
            public int[] point;
            public int delay_ms, hold_ms;
            public string[] with_keys;
            public bool guarded;
            public string[] selectors;
        }
        [Serializable] class Box {
            public string selector, text;
            public bool ready, control, clipped, occluded;
            public float x, y, width, height, font;
        }
        [Serializable] class Node {
            public string path;
            public List<string> components = new List<string>();
        }
        [Serializable] class World {
            public string scene;
            public bool truncated;
            public List<Node> nodes = new List<Node>();
        }
        [Serializable] class Signal { public string key, value; }
        [Serializable] class Sample {
            public int timeMs, inputMs;
            public List<Signal> signals = new List<Signal>();
            public World world;
            public int width = Screen.width, height = Screen.height;
            public string state;
            public bool hasDriver, pressKey, setKey;
            public List<Box> boxes = new List<Box>();
        }
        static readonly string Folder = Path.GetFullPath("GameEvolveCapture");
        static MonoBehaviour Driver() => UnityEngine.Object.FindObjectsByType<MonoBehaviour>(FindObjectsSortMode.None)
            .FirstOrDefault(x => x != null && x.GetType().Name == "GameEvolveDriver");
        static object Invoke(string method, params object[] args) {
            var driver = Driver();
            Assert.IsNotNull(driver, "GameEvolveDriver required for " + method);
            var action = driver.GetType().GetMethod(method, args.Select(x => x.GetType()).ToArray());
            Assert.IsNotNull(action, "GameEvolveDriver missing " + method);
            return action.Invoke(driver, args);
        }
        static string PathOf(Transform t) {
            string path = t.name;
            while (t.parent != null) { t = t.parent; path = t.name + "/" + path; }
            return path;
        }
        // Inspect names and component types only, never serialize user objects.
        // Bound traversal independently of the number of objects in a level.
        static World Observe() {
            var current = SceneManager.GetActiveScene();
            var world = new World { scene = current.name.Substring(0, Math.Min(120, current.name.Length)) };
            var pending = new Queue<Transform>();
            foreach (var root in current.GetRootGameObjects()) {
                if (!root.activeInHierarchy) continue;
                if (pending.Count == 512) { world.truncated = true; break; }
                pending.Enqueue(root.transform);
            }
            var nodes = new List<Node>();
            int visited = 0;
            while (pending.Count > 0 && visited++ < 512) {
                var t = pending.Dequeue();
                for (int i = 0; i < t.childCount; i++) {
                    if (pending.Count + visited >= 512) { world.truncated = true; break; }
                    var child = t.GetChild(i);
                    if (child.gameObject.activeInHierarchy) pending.Enqueue(child);
                }
                var node = new Node();
                foreach (var c in t.GetComponents<Component>()) {
                    if (!c || c is Transform || (c is Behaviour b && !b.isActiveAndEnabled)) continue;
                    var name = c.GetType().Name;
                    if (name.Length > 64 || node.components.Count == 8) { world.truncated = true; continue; }
                    if (!node.components.Contains(name)) node.components.Add(name);
                }
                if (node.components.Count == 0 && t.parent != null) continue;
                var path = PathOf(t);
                node.path = path.Length <= 180 ? path : "…"+path.Substring(path.Length - 179);
                nodes.Add(node);
            }
            world.truncated |= pending.Count > 0 || nodes.Count > 24;
            world.nodes = nodes.OrderByDescending(n => n.components.Any(c => c == "Button" || c == "Camera" || c == "Canvas" || c.EndsWith("Controller") || c.EndsWith("Manager") || c == "GameEvolveDriver")).Take(24).ToList();
            return world;
        }
#if GE_UGUI
        static GameObject Hit(Vector2 position, bool send) {
            if (EventSystem.current == null) return null;
            var data = new PointerEventData(EventSystem.current) { position = position, button = PointerEventData.InputButton.Left };
            var hits = new List<RaycastResult>();
            EventSystem.current.RaycastAll(data, hits);
            if (hits.Count == 0) return null;
            var go = hits[0].gameObject;
            var target = ExecuteEvents.GetEventHandler<IPointerClickHandler>(go);
            if (send && target != null) {
                data.pointerCurrentRaycast = data.pointerPressRaycast = hits[0];
                ExecuteEvents.ExecuteHierarchy(go, data, ExecuteEvents.pointerDownHandler);
                ExecuteEvents.ExecuteHierarchy(go, data, ExecuteEvents.pointerUpHandler);
                ExecuteEvents.Execute(target, data, ExecuteEvents.pointerClickHandler);
            }
            return target;
        }
        static Box Measure(RectTransform t, string selector) {
            var c = t.GetComponentInParent<Canvas>();
            if (!c) return null;
            var cam = c.rootCanvas.renderMode == RenderMode.ScreenSpaceOverlay ? null : c.rootCanvas.worldCamera;
            var corners = new Vector3[4];
            t.GetWorldCorners(corners);
            var a = RectTransformUtility.WorldToScreenPoint(cam, corners[0]);
            var b = RectTransformUtility.WorldToScreenPoint(cam, corners[2]);
            var button = t.GetComponent<Button>();
            var graphic = t.GetComponentsInChildren<Graphic>().FirstOrDefault(g => g is Text || g.GetType().Name == "TextMeshProUGUI");
            var label = graphic ? graphic.GetType().GetProperty("text")?.GetValue(graphic) as string : "";
            var font = graphic ? Convert.ToSingle(graphic.GetType().GetProperty("fontSize")?.GetValue(graphic)) : 0f;
            var blocked = button && Hit((a+b)/2, false) != t.gameObject;
            return new Box {
                selector=selector, x=a.x, y=Screen.height-b.y, width=b.x-a.x, height=b.y-a.y,
                clipped=a.x < -1 || a.y < -1 || b.x > Screen.width+1 || b.y > Screen.height+1,
                control=button != null, ready=button && button.IsInteractable() && !blocked, occluded=blocked,
                text=label ?? "", font=font
            };
        }
        static RectTransform Find(string selector) {
            var matches = UnityEngine.Object.FindObjectsByType<RectTransform>(FindObjectsSortMode.None)
                .Where(t => selector.Contains("/") ? PathOf(t)==selector : t.name==selector).Take(2).ToArray();
            Assert.Less(matches.Length,2,"Ambiguous UI selector: "+selector);
            return matches.FirstOrDefault();
        }
#endif
        // Reflect only explicitly listed primitive public fields of active game scripts.
        // No property getters, private fields, third-party packages or static objects.
        static readonly Dictionary<Type,FieldInfo[]> Fields = new Dictionary<Type,FieldInfo[]>();
        static HashSet<string> SignalNames;
        static FieldInfo[] GameFields(MonoBehaviour component) {
            var type = component.GetType();
            if (Fields.TryGetValue(type, out var known)) return known;
            var fields = type.GetFields(BindingFlags.Instance | BindingFlags.Public)
                .Where(f => SignalNames.Contains(f.Name) && (f.FieldType == typeof(int) ||
                    f.FieldType == typeof(bool) || f.FieldType == typeof(float) || f.FieldType == typeof(double)))
                .ToArray();
            if (fields.Length > 0) {
                var file = AssetDatabase.GetAssetPath(MonoScript.FromMonoBehaviour(component));
                if (!file.StartsWith("Assets/", StringComparison.Ordinal) ||
                    file.IndexOf("/Plugins/", StringComparison.OrdinalIgnoreCase) >= 0)
                    fields = Array.Empty<FieldInfo>();
            }
            return Fields[type] = fields;
        }
        static List<Signal> Signals(bool read) {
            var scene = SceneManager.GetActiveScene();
            var unique = new Dictionary<string,Signal>();
            foreach (var c in UnityEngine.Object.FindObjectsByType<MonoBehaviour>(FindObjectsSortMode.None)) {
                if (!c || !c.isActiveAndEnabled || c.gameObject.scene != scene) continue;
                foreach (var field in GameFields(c)) {
                    var key = c.GetType().Name + "." + field.Name;
                    if (key.Length > 120) continue;
                    if (unique.ContainsKey(key)) { unique[key] = null; continue; }
                    var item = new Signal { key = key };
                    unique.Add(key, item);
                    if (!read) continue;
                    var value = field.GetValue(c);
                    if (value is bool flag) item.value = flag ? "true" : "false";
                    else {
                        var number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                        if (double.IsNaN(number) || double.IsInfinity(number)) { unique[key] = null; continue; }
                        item.value = number.ToString("R", CultureInfo.InvariantCulture);
                    }
                }
            }
            return unique.Values.Where(x => x != null).OrderBy(x => x.key,StringComparer.Ordinal).Take(24).ToList();
        }
        static Sample Read(Step step, string state, bool discover) {
            var driver = Driver();
            var sample = new Sample { world = Observe(), hasDriver = driver != null &&
                driver.GetType().GetMethod("ReadState",Type.EmptyTypes)?.ReturnType == typeof(string) };
            if (driver != null && discover) {
                var type = driver.GetType();
                sample.pressKey = type.GetMethod("PressKey",new [] { typeof(string) })?.ReturnType == typeof(void);
                sample.setKey = type.GetMethod("SetKey",new [] { typeof(string), typeof(bool) })?.ReturnType == typeof(void);
            }
            if (discover || state == "@auto") sample.signals = Signals(state == "@auto");
            if (state == "ReadState") sample.state = (string)Invoke("ReadState");
#if GE_UGUI
            foreach(var b in UnityEngine.Object.FindObjectsByType<Button>(FindObjectsSortMode.InstanceID)) {
                var box = Measure((RectTransform)b.transform, PathOf(b.transform));
                if (box != null) sample.boxes.Add(box);
            }
            foreach (var s in step.selectors.Distinct()) {
                var t=Find(s);
                var box=t ? Measure(t,s) : null;
                if (box != null && !sample.boxes.Any(b=>b.selector==s)) {
                    box.control=false;
                    sample.boxes.Add(box);
                }
            }
#endif
            return sample;
        }
        static Regex Blocked;
#if GE_UGUI
        static void CheckMove(GameObject go) {
            var t = go ? go.transform as RectTransform : null;
            var box = t ? Measure(t, PathOf(t)) : null;
            Assert.IsTrue(box != null && box.ready && !Blocked.IsMatch(box.selector + " " + box.text), "Unverified local button");
        }
#endif
        static IEnumerator Act(Step step) {
            if (!String.IsNullOrEmpty(step.key)) {
                if (step.hold_ms == 0) Invoke("PressKey",step.key);
                else {
                    var keys = new [] { step.key }.Concat(step.with_keys ?? Array.Empty<string>()).ToArray();
                    var held = 0;
                    try {
                        foreach (var key in keys) {
                            Invoke("SetKey",key,true);
                            held++;
                        }
                        yield return new WaitForSecondsRealtime(step.hold_ms / 1000f);
                    } finally {
                        while (held > 0) Invoke("SetKey",keys[--held],false);
                    }
                }
            }
            if (String.IsNullOrEmpty(step.click) && step.point.Length==0) yield break;
#if GE_UGUI
            if (!String.IsNullOrEmpty(step.click)) {
                var t=Find(step.click);
                Assert.IsNotNull(t,"Missing control: "+step.click);
                if (step.guarded) CheckMove(t.gameObject);
                var box=Measure(t,step.click);
                Assert.IsTrue(box != null && box.ready,"Not clickable: "+step.click);
                Assert.AreEqual(t.gameObject,Hit(new Vector2(box.x+box.width/2, Screen.height-box.y-box.height/2),true));
            } else {
                if (step.guarded) CheckMove(Hit(new Vector2(step.point[0],Screen.height-step.point[1]),false));
                Assert.IsNotNull(Hit(new Vector2(step.point[0],Screen.height-step.point[1]),true),"No click handler at point");
            }
#else
            Assert.Fail("Pointer input requires com.unity.ugui");
#endif
        }

        [UnityTest, Timeout(240000)]
        public IEnumerator Capture() {
            var request = JsonUtility.FromJson<Request>(File.ReadAllText(Path.Combine(Folder,"request.json")));
            Fields.Clear();
            Blocked = new Regex(request.blocked, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            SignalNames = new HashSet<string>(request.signalNames, StringComparer.OrdinalIgnoreCase);
            for(int s=0; s<request.scenes.Length; s++) {
                var scene = request.scenes[s];
                PlayModeWindow.SetCustomRenderingResolution((uint)scene.width,(uint)scene.height,"GameEvolve");
                yield return null;
                yield return SceneManager.LoadSceneAsync(scene.path,LoadSceneMode.Single);
                yield return null;
                if(scene.muted) AudioListener.volume=0;
                if(!String.IsNullOrEmpty(scene.seed) || scene.reduced_motion)
                    Invoke("ResetScenario",scene.seed ?? "",scene.reduced_motion);
                yield return new WaitForSecondsRealtime(0.65f);
                var first = scene.steps[0];
                if (!String.IsNullOrEmpty(first.click) || !String.IsNullOrEmpty(first.key) || first.point.Length != 0)
                    File.WriteAllText(Path.Combine(Folder,s+"-opening.json"),JsonUtility.ToJson(Observe()));
                var steps = new List<Step>(scene.steps);
                var origin = Time.realtimeSinceStartup;
                for(int i=0; i<steps.Count; i++) {
                    var step=steps[i];
                    var inputMs = Mathf.RoundToInt((Time.realtimeSinceStartup - origin) * 1000f);
                    yield return Act(step);
#if GE_UGUI
                    if(!String.IsNullOrEmpty(step.wait_for)) {
                        float until=Time.realtimeSinceStartup+5;
                        while(!Find(step.wait_for) && Time.realtimeSinceStartup < until) yield return null;
                        Assert.IsNotNull(Find(step.wait_for),"Wait timed out: "+step.wait_for);
                    }
#else
                    Assert.IsTrue(String.IsNullOrEmpty(step.wait_for),"wait_for requires com.unity.ugui");
#endif
                    yield return new WaitForSecondsRealtime(step.delay_ms / 1000f);
                    yield return null;
                    var stem=Path.Combine(Folder,s+"-"+i);
                    // Publish a complete sample before requesting the next action.
                    // No network listener, scripts, screenshot stream or persistent server.
                    var sample = Read(step,scene.state,s == 0 && i == 0);
                    sample.inputMs = inputMs;
                    sample.timeMs = Mathf.RoundToInt((Time.realtimeSinceStartup - origin) * 1000f);
                    File.WriteAllText(stem+".tmp",JsonUtility.ToJson(sample));
                    File.Move(stem+".tmp",stem+".json");
                    if (request.interactive) {
                        if (i + 1 < steps.Count) continue;
                        var file = stem+"-next.json";
                        var deadline = Time.realtimeSinceStartup + 12f;
                        while (!File.Exists(file) && Time.realtimeSinceStartup < deadline) yield return null;
                        Assert.IsTrue(File.Exists(file),"Playtest controller timeout");
                        var next = JsonUtility.FromJson<Next>(File.ReadAllText(file));
                        if (next.stop) break;
                        Assert.IsTrue(steps.Count < 16 && next.step != null && next.step.guarded,
                            "Invalid playtest step");
                        steps.Add(next.step);
                        continue;
                    }
                    ScreenCapture.CaptureScreenshot(stem+".png");
                    var end=Time.realtimeSinceStartup+8;
                    while(!File.Exists(stem+".png") && Time.realtimeSinceStartup<end) yield return null;
                    Assert.IsTrue(File.Exists(stem+".png"),"Game view not rendered");
                }
            }
        }
    }
}
#endif

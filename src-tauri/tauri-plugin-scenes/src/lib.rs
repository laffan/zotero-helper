//! iPadOS windows, once the app takes more than one
//! (`UIApplicationSupportsMultipleScenes`, src-tauri/Info.ios.plist).
//!
//! The windows the app opens itself (the header's New Window menu,
//! src/lib/windows/) are made by the page, as `WebviewWindow`s: Tauri
//! asks iPadOS for a scene for each. The system asks for scenes of its
//! own too — New Window from the app icon's menu or the App Exposé "+",
//! a scene put back after a relaunch — and Tauri hands those over as
//! `RunEvent::SceneRequested` with no window in them. This builds one,
//! the app as it opens (a fresh window), for each application scene;
//! not for a connected monitor's session (declined, here and by the
//! Swift side, ios/Sources/ScenesPlugin.swift, which also sends links
//! to a window already open), nor for a role unknown, nor past a cap —
//! a stop on a runaway loop of scenes asking for scenes (in Hush, tao's
//! `set_focus` asked for one each time it was called).
//!
//! Ported from Hush's `ios_scene.rs` and tauri-plugin-scene-reuse.
//!
//! `activate` brings one window forward, by its label: a link for a PDF
//! another window shows is handed to that window (src/lib/links.ts), and
//! iPadOS has to be asked to show its scene. tao's `set_focus` can't be
//! used for it: on iOS 17 and later it asks for a new scene rather than
//! the window's own (`UISceneSessionActivationRequest.request()`), which
//! opens an empty window. This asks for the window's own session —
//! unless that window is already on screen on another display than the
//! window iPadOS brought forward for the link (an external monitor under
//! Stage Manager): an activation request brings a windowed scene to the
//! display in use, and the reader's PDF window left the monitor for the
//! iPad's screen. Shown already, it follows the link where it is.
//!
//! Everywhere but iOS this is a no-op.

use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};
#[cfg(target_os = "ios")]
use tauri::Manager;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_scenes);

/// Bring the window labelled `label` forward: on the iPad, its scene is
/// activated (shown, in front) — or left where it is when it is on
/// screen on another display (see the module's comment). Says which, for
/// the log. Elsewhere nothing — the page raises a desktop window itself.
/// Async, so that it can wait for the main thread's answer.
#[tauri::command]
async fn activate<R: Runtime>(app: AppHandle<R>, label: String) -> Result<String, String> {
    #[cfg(target_os = "ios")]
    {
        let window = app
            .get_webview_window(&label)
            .ok_or_else(|| format!("no window {label}"))?;
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .with_webview(move |webview| {
                let done = unsafe { ios::activate(webview.inner() as *mut objc2::runtime::AnyObject) };
                let _ = tx.send(done);
            })
            .map_err(|e| e.to_string())?;
        return rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .map(String::from)
            .map_err(|_| "no answer from the main thread".into());
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, label);
        Ok("not an iPad".into())
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    // Windows built for the system's scenes so far.
    #[cfg(target_os = "ios")]
    let mut built = 0u32;
    Builder::new("scenes")
        .invoke_handler(tauri::generate_handler![activate])
        .setup(|_app, _api| {
            #[cfg(target_os = "ios")]
            _api.register_ios_plugin(init_plugin_scenes)?;
            Ok(())
        })
        .on_event(move |_app, _event| {
            #[cfg(target_os = "ios")]
            if let tauri::RunEvent::SceneRequested { scene, .. } = _event {
                // The event's `Retained<UIScene>`, as the object it is.
                let ptr = &**scene as *const _ as *mut objc2::runtime::AnyObject;
                if unsafe { ios::accept(ptr, built) } {
                    built += 1;
                    ios::build(_app, built);
                }
            }
        })
        .build()
}

#[cfg(target_os = "ios")]
mod ios {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use std::ffi::{c_char, CStr};
    use tauri::{AppHandle, Runtime, WebviewUrl, WebviewWindowBuilder};

    /// Windows built for the system's scenes in one run, at most: nobody
    /// opens nine iPad windows; a loop does.
    const MAX_SCENE_WINDOWS: u32 = 8;

    /// An `NSString`'s text.
    unsafe fn text(s: *mut AnyObject) -> String {
        if s.is_null() {
            return String::new();
        }
        let chars: *const c_char = unsafe { msg_send![s, UTF8String] };
        if chars.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(chars) }.to_string_lossy().into_owned()
        }
    }

    /// Ask for a scene's session to be torn down (a monitor's).
    unsafe fn destroy(scene: *mut AnyObject) {
        unsafe {
            let session: *mut AnyObject = msg_send![scene, session];
            let app: *mut AnyObject = msg_send![objc2::class!(UIApplication), sharedApplication];
            if session.is_null() || app.is_null() {
                return;
            }
            let _: () = msg_send![
                app,
                requestSceneSessionDestruction: session,
                options: std::ptr::null_mut::<AnyObject>(),
                errorHandler: std::ptr::null_mut::<AnyObject>()
            ];
        }
    }

    /// Whether to build a window for `scene`, `built` having been built
    /// so far. The role is matched by its name: the external display's
    /// was renamed in iOS 16 and both names are still handed out.
    ///
    /// # Safety
    /// `scene` must be a live `UIScene`.
    pub unsafe fn accept(scene: *mut AnyObject, built: u32) -> bool {
        if scene.is_null() {
            return false;
        }
        let role = unsafe {
            let session: *mut AnyObject = msg_send![scene, session];
            if session.is_null() {
                String::new()
            } else {
                text(msg_send![session, role])
            }
        };
        if role.contains("ExternalDisplay") {
            eprintln!("scenes: declined an external-display scene; iPadOS mirrors instead");
            unsafe { destroy(scene) };
            return false;
        }
        if !role.contains("WindowSceneSessionRoleApplication") {
            eprintln!("scenes: declined a scene of unknown role {role:?}");
            return false;
        }
        if built >= MAX_SCENE_WINDOWS {
            eprintln!("scenes: refused a scene, {built} built already — something asks for scenes in a loop");
            return false;
        }
        true
    }

    /// `UISceneActivationState`: on screen, with or without the focus.
    const FOREGROUND_ACTIVE: isize = 0;
    const FOREGROUND_INACTIVE: isize = 1;

    /// Another of the app's scenes in the foreground with the focus — the
    /// one iPadOS brought forward for the link — on another screen than
    /// `screen`.
    unsafe fn active_elsewhere(app: *mut AnyObject, scene: *mut AnyObject, screen: *mut AnyObject) -> bool {
        unsafe {
            let set: *mut AnyObject = msg_send![app, connectedScenes];
            if set.is_null() {
                return false;
            }
            let all: *mut AnyObject = msg_send![set, allObjects];
            let count: usize = msg_send![all, count];
            for i in 0..count {
                let other: *mut AnyObject = msg_send![all, objectAtIndex: i];
                if other.is_null() || other == scene {
                    continue;
                }
                let windowed: bool = msg_send![other, isKindOfClass: objc2::class!(UIWindowScene)];
                if !windowed {
                    continue;
                }
                let state: isize = msg_send![other, activationState];
                let its: *mut AnyObject = msg_send![other, screen];
                if state == FOREGROUND_ACTIVE && !its.is_null() && its != screen {
                    return true;
                }
            }
            false
        }
    }

    /// Ask iPadOS to show the scene `webview` (a `WKWebView`) is in, in
    /// front: an activation request for that scene's own session — unless
    /// it is on screen already on another display than the app's active
    /// scene, where the request would move it to that one. What was done.
    ///
    /// # Safety
    /// `webview` must be a live `WKWebView`; called on the main thread.
    pub unsafe fn activate(webview: *mut AnyObject) -> &'static str {
        if webview.is_null() {
            return "no web view";
        }
        unsafe {
            let window: *mut AnyObject = msg_send![webview, window];
            if window.is_null() {
                return "not in a window";
            }
            let scene: *mut AnyObject = msg_send![window, windowScene];
            if scene.is_null() {
                return "not in a scene";
            }
            let app: *mut AnyObject = msg_send![objc2::class!(UIApplication), sharedApplication];
            let session: *mut AnyObject = msg_send![scene, session];
            if session.is_null() || app.is_null() {
                return "no session";
            }
            let state: isize = msg_send![scene, activationState];
            if state == FOREGROUND_ACTIVE || state == FOREGROUND_INACTIVE {
                let screen: *mut AnyObject = msg_send![scene, screen];
                if active_elsewhere(app, scene, screen) {
                    return "on screen on another display: left there";
                }
            }
            let request: *mut AnyObject =
                msg_send![objc2::class!(UISceneSessionActivationRequest), requestWithSession: session];
            if request.is_null() {
                return "no activation request";
            }
            let _: () = msg_send![
                app,
                activateSceneSessionForRequest: request,
                errorHandler: std::ptr::null_mut::<AnyObject>()
            ];
            "activated"
        }
    }

    /// The window for the system's `n`th scene: the app as it opens.
    pub fn build<R: Runtime>(app: &AppHandle<R>, n: u32) {
        let label = format!("window-scene-{n}");
        if let Err(e) = WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::default()).build() {
            eprintln!("scenes: could not build {label}: {e}");
        }
    }
}

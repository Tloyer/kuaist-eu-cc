use std::{
  fs,
  net::{SocketAddr, TcpStream},
  path::PathBuf,
  process::{Child, Command, Stdio},
  sync::Mutex,
  thread,
  time::Duration,
};

use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

struct ServerProcess(Mutex<Option<Child>>);

fn main() {
  tauri::Builder::default()
    .setup(|app| {
      let project_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
      let resource_dir = app.path().resource_dir().unwrap_or_else(|_| project_root.clone());
      let app_data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| project_root.join("desktop-data"));
      let _ = fs::create_dir_all(&app_data_dir);

      let child_result = start_local_server(&project_root, &resource_dir, &app_data_dir);
      let mut launch_url = WebviewUrl::External("http://localhost:3456".parse().unwrap());
      let mut child = None;

      match child_result {
        Ok(process) => {
          child = process;
          wait_for_server(3456);
          if !is_port_open(3456) {
            launch_url = error_page_url(&app_data_dir, "本地接收服务启动超时，请重新打开应用。");
          }
        }
        Err(error) => {
          launch_url = error_page_url(&app_data_dir, &error);
        }
      }

      app.manage(ServerProcess(Mutex::new(child)));

      WebviewWindowBuilder::new(app, "main", launch_url)
      .title("快收台")
      .inner_size(1280.0, 900.0)
      .min_inner_size(980.0, 720.0)
      .build()?;

      Ok(())
    })
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { .. } = event {
        if let Some(state) = window.try_state::<ServerProcess>() {
          if let Ok(mut child) = state.0.lock() {
            if let Some(process) = child.as_mut() {
              let _ = process.kill();
            }
          }
        }
      }
    })
    .run(tauri::generate_context!())
    .expect("error while running 快收台 desktop app");
}

fn start_local_server(
  project_root: &PathBuf,
  resource_dir: &PathBuf,
  app_data_dir: &PathBuf,
) -> Result<Option<Child>, String> {
  if is_port_open(3456) {
    return Ok(None);
  }

  let runtime_dir = resource_dir.join("resources").join("desktop-runtime");
  let bundled_node = runtime_dir.join(if cfg!(target_os = "windows") { "node.exe" } else { "node" });
  let bundled_server = runtime_dir.join("server.bundle.cjs");
  let bundled_public = resource_dir.join("resources").join("public");
  let bundled_cloudflared = resource_dir
    .join("resources")
    .join("sidecars")
    .join(if cfg!(target_os = "windows") { "cloudflared.exe" } else { "cloudflared" });

  let node_command = if bundled_node.exists() {
    bundled_node
  } else {
    PathBuf::from("node")
  };
  let server_entry = if bundled_server.exists() {
    bundled_server
  } else {
    project_root.join("server.js")
  };
  let public_dir = if bundled_public.exists() {
    bundled_public
  } else {
    project_root.join("public")
  };

  Command::new(node_command)
    .arg(server_entry)
    .current_dir(app_data_dir)
    .env("LOCAL_RECEIVER_HOME", app_data_dir)
    .env("LOCAL_RECEIVER_PUBLIC_DIR", public_dir)
    .env("CLOUDFLARED_PATH", bundled_cloudflared)
    .stdout(Stdio::inherit())
    .stderr(Stdio::inherit())
    .spawn()
    .map(Some)
    .map_err(|error| format!("Failed to start Node server: {error}"))
}

fn wait_for_server(port: u16) {
  for _ in 0..50 {
    if is_port_open(port) {
      return;
    }
    thread::sleep(Duration::from_millis(100));
  }
}

fn is_port_open(port: u16) -> bool {
  let address = SocketAddr::from(([127, 0, 0, 1], port));
  TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()
}

fn error_page_url(app_data_dir: &PathBuf, message: &str) -> WebviewUrl {
  let error_path = app_data_dir.join("startup-error.html");
  let escaped = html_escape(message);
  let body = format!(
    r#"<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>快收台启动失败</title>
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#080d1b;color:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}}
main{{width:min(680px,calc(100% - 40px));padding:28px;border:1px solid rgba(119,167,255,.25);border-radius:18px;background:#121a2d}}
h1{{margin:0 0 12px}}
p{{color:#b8c3d8;line-height:1.7}}
code{{display:block;white-space:pre-wrap;padding:14px;border-radius:12px;background:#1b253b;color:#cfe1ff}}
</style>
<main>
<h1>快收台启动失败</h1>
<p>本地接收服务没有正常启动。</p>
<code>{}</code>
</main>
</html>"#,
    escaped
  );
  let _ = fs::write(&error_path, body);

  let url = Url::from_file_path(error_path)
    .unwrap_or_else(|_| "about:blank".parse().unwrap());
  WebviewUrl::External(url)
}

fn html_escape(value: &str) -> String {
  value
    .replace('&', "&amp;")
    .replace('<', "&lt;")
    .replace('>', "&gt;")
    .replace('"', "&quot;")
}

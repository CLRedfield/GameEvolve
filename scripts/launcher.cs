using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Launcher
{
    [STAThread]
    private static int Main()
    {
        string folder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        string executable = Path.Combine(folder, "GameEvolve.exe");
        try
        {
            if (!File.Exists(executable) || !File.Exists(Path.Combine(folder, "resources", "app", "package.json")))
                throw new FileNotFoundException("找不到应用文件。请完整解压安装包，将 GameEvolve.exe 和 app 文件夹放在一起。");

            // Preserve the original argument quoting without passing through a shell.
            string command = Environment.CommandLine.TrimStart();
            int end = command[0] == '"' ? command.IndexOf('"', 1) + 1 : command.IndexOf(' ');
            using (Process.Start(new ProcessStartInfo(executable, end > 0 ? command.Substring(end) : "") {
                UseShellExecute = false,
                WorkingDirectory = folder
            })) { }
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "GameEvolve 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

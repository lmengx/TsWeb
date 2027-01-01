using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Test-only: an independently created hidden console, never an existing server.
public static class TsWebHotloadTestConsole {
  [StructLayout(LayoutKind.Sequential)] public struct Coord { public short x,y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public short left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Screen { public Coord size,cursor; public short attributes; public Rect window; public Coord maximum; }
  [StructLayout(LayoutKind.Explicit,CharSet=CharSet.Unicode,Size=20)] public struct Input {
    [FieldOffset(0)] public short type;
    [FieldOffset(4)] public int down;
    [FieldOffset(8)] public short repeat;
    [FieldOffset(10)] public short key;
    [FieldOffset(12)] public short scan;
    [FieldOffset(14)] public char character;
  }
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetConsoleProcessList([Out] uint[] members,uint count);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetConsoleScreenBufferInfo(SafeFileHandle output,out Screen screen);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ReadConsoleOutputCharacterW(SafeFileHandle output,[Out] char[] text,uint count,Coord start,out uint read);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool WriteConsoleInputW(SafeFileHandle input,Input[] buffer,uint count,out uint written);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern short VkKeyScanW(char c);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint key,uint map);
  public static string Operate(uint pid,string input) {
    FreeConsole();
    if (!AttachConsole(pid)) throw new InvalidOperationException("Cannot attach OWNED test console: "+Marshal.GetLastWin32Error());
    try {
      var members=new uint[8]; uint count=GetConsoleProcessList(members,8);
      uint self=(uint)System.Diagnostics.Process.GetCurrentProcess().Id;
      if (count!=2 || !((members[0]==pid&&members[1]==self)||(members[1]==pid&&members[0]==self)))
        throw new InvalidOperationException("Refuse shared test console");
      if (input!=null) {
        string text=input.Replace("\r\n","\r").Replace("\n","\r");
        using(var handle=CreateFileW("CONIN$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
          var events=new Input[text.Length*2];
          for(int i=0;i<text.Length;i++) {
            short key=(short)(text[i]=='\r'?13:VkKeyScanW(text[i])&255);
            events[i*2]=new Input { type=1,down=1,repeat=1,key=key,scan=(short)MapVirtualKeyW((uint)key,0),character=text[i] };
            events[i*2+1]=events[i*2]; events[i*2+1].down=0;
          }
          uint written;
          if(!WriteConsoleInputW(handle,events,(uint)events.Length,out written)||written!=events.Length) throw new InvalidOperationException("Test input write failed");
        }
      }
      using(var output=CreateFileW("CONOUT$",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
        Screen screen;
        if(!GetConsoleScreenBufferInfo(output,out screen)) throw new InvalidOperationException("Test console buffer unavailable");
        var text=new char[Math.Min(30000,screen.size.x*(screen.cursor.y+1))]; uint read;
        if(!ReadConsoleOutputCharacterW(output,text,(uint)text.Length,new Coord(),out read)) throw new InvalidOperationException("Test console read failed");
        return new string(text,0,(int)read);
      }
    } finally { FreeConsole(); }
  }
}

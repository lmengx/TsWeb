namespace TsWebPerformance;

internal sealed class NetworkCapture(Recorder recorder)
{
    public void Incoming(byte[]? buffer, int start, int length, int player)
    {
        if (buffer == null || start < 0 || length < 1 || start >= buffer.Length || length > buffer.Length - start) return;
        // MessageBuffer.GetData already includes the message ID, but excludes the length prefix.
        recorder.Packet(false, player, buffer[start], length + 2);
    }
    public void Outgoing(byte[]? buffer, int offset, int size, int player)
    {
        if (buffer == null || offset < 0 || size < 3 || offset > buffer.Length || size > buffer.Length - offset) return;
        var end = offset + size;
        for (var index = offset; index + 3 <= end;)
        {
            int length = buffer[index] | buffer[index + 1] << 8;
            if (length < 3 || length > end - index) break;
            recorder.Packet(true, player, buffer[index + 2], length); index += length;
        }
    }
}

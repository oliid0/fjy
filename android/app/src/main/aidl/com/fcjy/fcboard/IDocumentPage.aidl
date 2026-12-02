package com.fcjy.fcboard;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
interface IDocumentPage {
    ParcelFileDescriptor open(in String[] parts, out Bundle metadata);
}
